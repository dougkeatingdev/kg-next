import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { Graph } from "../src/graph";

const config = { graph: "crosswalk", endpoint: "mem://", model: "fake", dimensions: 2, allowedScopes: [] };
const scopes = ["public"];
const at = "2026-01-01";
const catalog = {
  mode: "learned",
  predicates: [
    { id: "name", kind: "string", cardinality: "one" },
    { id: "weight", kind: "number", unit: "kg", cardinality: "one" },
  ],
};
const alias = { predicate: "label", rules: [{ target: "name" }] };
function batch(base: number, size = 1, scope = "public") {
  return {
    operation: "write-" + base,
    base,
    scope,
    authority: 12,
    source: { id: "source-" + base, revision: "1", family: "directory", text: "Name" },
    claims: Array.from({ length: size }, (_, i) => ({
      subject: "item-" + base + "-" + i,
      predicate: "label",
      value: { scalar: "Name" },
      validFrom: at,
      start: 0,
      end: 4,
    })),
  };
}
async function preview(g: Graph, snapshot: number, plan: object = alias) {
  const result = await g.crosswalk({ action: "preview", scope: "public", snapshot, plan }, scopes);
  if (!("fingerprint" in result)) throw Error("Expected a preview");
  return result;
}
function apply(p: Awaited<ReturnType<typeof preview>>, base = p.snapshot, cursor = p.cursor) {
  const { scope, snapshot, plan, fingerprint } = p;
  return {
    action: "apply",
    operation: "page-" + base,
    scope,
    snapshot,
    base,
    plan,
    fingerprint,
    reviewer: "owner",
    reviewed: true,
    cursor,
  };
}

test("public crosswalk replays 1001 originals once across restarts, without cursor skips", async () => {
  const root = await mkdtemp("test/indexed-governance-");
  const options = { ...config, endpoint: "surrealkv://" + root + "/db" };
  let g = await Graph.open(options);
  try {
    await g.release({ operation: "release", base: 0, catalog });
    const first = await g.publish(batch(1, 250));
    for (let i = 2; i <= 5; i++) await g.publish(batch(i, i === 5 ? 1 : 250));
    const p = await preview(g, 6);
    expect(p.total).toBe(1001);
    const command = apply(p);
    await expect(g.crosswalk({ ...command, cursor: 1 }, scopes)).rejects.toThrow("cursor");
    await expect(g.crosswalk({ ...command, fingerprint: "0".repeat(64) }, scopes)).rejects.toThrow("Stale");
    const r = await g.crosswalk(command, scopes);
    expect(r).toMatchObject({ k: 7, created: 250, crosswalk: { cursor: 250, done: false } });
    await g.close();
    g = await Graph.open(options);
    expect(await g.crosswalk(command, scopes)).toEqual(r);
    expect((await preview(g, 6)).cursor).toBe(250);
    await expect(g.crosswalk(apply(p, 7, 500), scopes)).rejects.toThrow("cursor");
    await expect(
      g.replay({ observation: first.observations[0]!.uid, operation: "repeat", base: 7 }, scopes),
    ).rejects.toThrow("crosswalk");
    for (let i = 1; i <= 4; i++) {
      const result = await g.crosswalk(apply(p, 6 + i, 250 * i), scopes);
      expect(result).toMatchObject({
        created: i === 4 ? 1 : 250,
        crosswalk: { cursor: Math.min(1001, (i + 1) * 250), done: i === 4 },
      });
    }
    await expect(g.crosswalk(apply(p, 11, 1001), scopes)).rejects.toThrow("completed");
    expect((await g.query({ predicate: "label", at }, scopes)).count).toBe(1001);
    expect((await g.query({ predicate: "name", at, k: 6 }, scopes)).count).toBe(0);
    expect(
      (await g.query({ predicate: "name", at, subject: "item-1-0" }, scopes)).hits[0]!.segments[0]!.version,
    ).toMatchObject({ authority: 12, evidence: [{ quote: "Name", source: "source-1" }] });
    expect((await g.publish(batch(11))).observations[0]!.disposition).toBe("accepted");
    await expect(g.release({ operation: "erase", base: 12, catalog })).rejects.toThrow("reviewed");
  } finally {
    await g.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 45000);

test("split rules require disjoint compatible targets, a reviewed public cohort and a fresh base", async () => {
  const g = await Graph.open(config);
  try {
    await g.release({ operation: "release", base: 0, catalog });
    const sample = batch(1);
    const weight = { ...sample.claims[0], value: { scalar: 3 }, qualifiers: { unit: "kg" } };
    await g.publish({
      ...sample,
      claims: [...sample.claims, weight, { ...sample.claims[0], predicate: "other" }],
    });
    await g.publish(batch(2, 1, "private"));
    const plan = {
      predicate: "label",
      rules: [
        { kind: "string", target: "name" },
        { kind: "number", unit: "kg", target: "weight" },
      ],
    };
    const p = await preview(g, 3, plan);
    expect(p.total).toBe(2);
    const report = await g.discover({}, scopes);
    expect(report.clusters[0]).toMatchObject({ left: "label", right: "other", shared: 2 });
    await expect(g.crosswalk(apply(p), ["private"])).rejects.toThrow("Scope");
    await expect(g.crosswalk({ ...apply(p), scope: "private" }, scopes)).rejects.toThrow();
    await expect(preview(g, 3, { ...plan, predicate: "name" })).rejects.toThrow("collision");
    await expect(
      preview(g, 3, { ...plan, rules: [plan.rules[0], { unit: "kg", target: "weight" }] }),
    ).rejects.toThrow("Overlapping");
    await expect(preview(g, 3, alias)).rejects.toThrow("Incompatible");
    await g.publish(batch(3));
    await expect(g.crosswalk(apply(p, 4), scopes)).rejects.toThrow("Stale");
    const reviewed = await preview(g, 4, plan);
    await g.crosswalk(apply(reviewed), scopes);
    expect((await g.query({ at, predicate: "weight" }, scopes)).count).toBe(1);
    expect((await g.query({ at, predicate: "name" }, ["private"])).count).toBe(0);
    expect((await g.discover({}, scopes)).candidates.map((c) => c.predicate)).toEqual(["other"]);
    const fresh = batch(5);
    const result = await g.publish({
      ...fresh,
      claims: [
        { ...weight, subject: "another" },
        { ...fresh.claims[0], value: { scalar: true } },
      ],
    });
    expect(result.observations.map((o) => o.disposition)).toEqual(["accepted", "quarantined"]);
    await expect(g.query({ at, predicate: "label" }, scopes)).rejects.toThrow("canonical split");
  } finally {
    await g.close();
  }
});

test("discovery components are advisory and exclude private neighbors", async () => {
  const g = await Graph.open(config);
  try {
    const initial = batch(0);
    const claims = ["label", "other", "title"].map((predicate) => ({ ...initial.claims[0], predicate }));
    await g.publish({ ...initial, claims });
    await g.publish({ ...batch(1, 1, "private"), claims: [{ ...claims[0], predicate: "restricted" }] });
    const result = await g.discover({}, ["public", "private"]);
    expect(result.neighborhoodGroups).toEqual({
      advisory: true,
      threshold: 0.5,
      partial: false,
      groups: [["label", "other", "title"]],
    });
    expect(result.clusters).toHaveLength(3);
    expect(JSON.stringify(result)).not.toContain("restricted");
  } finally {
    await g.close();
  }
});

test("a withdrawal after the first page cannot be resurrected by replay", async () => {
  const g = await Graph.open(config);
  try {
    await g.release({ operation: "release", base: 0, catalog });
    await g.publish(batch(1, 250));
    const last = batch(2);
    await g.publish(last);
    const p = await preview(g, 3);
    await g.crosswalk(apply(p), scopes);
    await g.publish({ ...batch(4), claims: [{ ...last.claims[0], predicate: "name", action: "retract" }] });
    await expect(g.crosswalk(apply(p, 5, 250), scopes)).rejects.toThrow("later correction");
    expect((await preview(g, 3)).cursor).toBe(250);
    expect((await g.query({ at, predicate: "name", subject: "item-2-0" }, scopes)).hits).toEqual([]);
  } finally {
    await g.close();
  }
});
