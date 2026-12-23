import { surfaces } from "../src/indexes";
import { subjectTag } from "../src/removal";
import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { Graph } from "../src/graph";
import { api } from "../src/http";

const scopes = ["public"];
const vectors = (model: string, dimensions: number) => ({
  model,
  dimensions,
  allowedScopes: scopes,
  inference: {
    extract: async () => [],
    embed: async (texts: string[]) => texts.map(() => Array<number>(dimensions).fill(1)),
  },
});
const config = {
  graph: "migration_graph",
  endpoint: "mem://",
  ...vectors("old", 2),
  migrationTarget: vectors("new", 3),
};
const query = { at: "2026-05-01", query: "machine", semantic: "strict", plan: "dual" };
function report(base: number, entity: string) {
  const text = "Alice works at " + entity;
  return {
    operation: "op" + base,
    base,
    scope: "public",
    authority: 0,
    source: { id: "src" + base, revision: "1", family: "fixture", text },
    claims: [
      {
        subject: "Alice",
        predicate: "employer",
        value: { entity },
        start: 0,
        end: text.length,
        validFrom: "2026-01-01",
        validTo: "2027-01-01",
        action: base === 1 ? "assert" : "replace",
      },
    ],
  };
}

test("in-flight query pins the original encoder, cutover and subsequent writes survive restart", async () => {
  const root = await mkdtemp("test/migrate-");
  const options = { ...config, endpoint: "surrealkv://" + root + "/data" };
  let g: Graph | undefined;
  try {
    g = await Graph.open(options);
    await g.release({
      operation: "release",
      base: 0,
      catalog: { mode: "fixed", predicates: [{ id: "employer", kind: "entity", cardinality: "one" }] },
    });
    await g.publish(report(1, "Atlas"));
    await g.embeddings.drain();
    await g.migrate({ action: "start" });
    expect((await g.migrate({ action: "step" })).ready).toBe(true);
    const old = await g.query(query, scopes, async () => {
      expect((await g!.migrate({ action: "activate" })).state).toBe("active");
    });
    expect(old).toMatchObject({ model: "old", k: 2, coverage: "complete" });
    expect(g.config.model).toBe("new");
    await g.publish(report(2, "Birch"));
    expect(await g.embeddings.drain()).toBe(1);
    await g.close();
    g = undefined;
    await expect(Graph.open({ ...options, migrationTarget: undefined })).rejects.toThrow("differs");
    g = await Graph.open(options);
    expect(g.config.model).toBe("new");
    for (const plan of ["exact", "dual", "history"]) {
      const before = await g.query({ ...query, plan, k: 2 }, scopes);
      expect(before.hits[0]?.segments[0]?.version.value).toEqual({ entity: "Atlas" });
      expect(before.retrieval.used).toBe(plan === "exact" ? "exact" : "diskann");
      const now = await g.query({ ...query, plan }, scopes);
      expect(now.hits[0]?.segments[0]?.version.value).toEqual({ entity: "Birch" });
      expect(now.retrieval.used).toBe(plan === "exact" ? "exact" : plan === "dual" ? "hnsw" : "diskann");
    }
    const generation = g.indexes.generation;
    const removalsFile = root + "/removals.json";
    await Bun.write(
      removalsFile,
      JSON.stringify({ graph: config.graph, format: "kg-removal-v1", tags: [subjectTag("Alice")] }),
    );
    await g.close();
    g = undefined;
    g = await Graph.open({ ...options, removalsFile });
    expect(g.indexes.generation).toBe(generation);
    expect(g.indexes.has("public")).toBe(true);
    expect(await g.migrate({ action: "status" })).toMatchObject({ state: "active", total: 0, pending: 0 });
    const [markers, jobs] = await g.db.query<[{ complete: boolean }[], unknown[]]>(
      "SELECT complete FROM kg_surface; SELECT id FROM kg_search",
    );
    expect(markers).toEqual([{ complete: true }, { complete: true }]);
    expect(jobs).toHaveLength(0);
    for (const key of ["", generation]) {
      for (const table of Object.values(surfaces("public", key))) {
        const [rows] = await g.db.query<[unknown[]]>(`SELECT id FROM ${table}`);
        expect(rows).toHaveLength(0);
      }
    }
  } finally {
    await g?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 20000);

test("only admins can migrate and requests cannot override the configured target", async () => {
  const g = await Graph.open(config);
  const admin = randomUUID(),
    reader = randomUUID();
  const readersFile = "test/.grants-" + randomUUID() + ".json";
  try {
    await Bun.write(
      readersFile,
      JSON.stringify([{ tokenHash: createHash("sha256").update(reader).digest("hex"), scopes, epoch: 1 }]),
    );
    const handler = api(g, { admin, readersFile });
    const submit = (token: string, body: unknown) =>
      handler(
        new Request("http://localhost/v1/index/migrate", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
          body: JSON.stringify(body),
        }),
      );
    expect((await submit(reader, { action: "start" })).status).toBe(403);
    expect((await submit(admin, { action: "start", model: "other" })).status).toBe(400);
    expect((await submit(admin, { action: "step", limit: 129 })).status).toBe(400);
    expect((await submit(admin, { action: "start" })).status).toBe(200);
    expect((await submit(admin, { action: "abort" })).status).toBe(200);
  } finally {
    await g.close();
    await rm(readersFile, { force: true });
  }
});

test("writes during provider work are replayed over multiple keyset pages", async () => {
  let g: Graph;
  let publish = true;
  const proposal = report(2, "Birch");
  const migrationTarget = {
    ...config.migrationTarget,
    inference: {
      ...config.migrationTarget.inference,
      embed: async (texts: string[]) => {
        if (publish) {
          publish = false;
          await g.publish({
            ...proposal,
            claims: Array.from({ length: 130 }, (_, i) => ({
              ...proposal.claims[0]!,
              subject: i ? "Person" + i : "Alice",
            })),
          });
        }
        return texts.map(() => [1, 2, 3]);
      },
    },
  };
  g = await Graph.open({ ...config, migrationTarget });
  try {
    await g.release({
      operation: "release",
      base: 0,
      catalog: { mode: "fixed", predicates: [{ id: "employer", kind: "entity", cardinality: "one" }] },
    });
    await g.publish(report(1, "Atlas"));
    await g.migrate({ action: "start" });
    expect(await g.migrate({ action: "step" })).toMatchObject({ through: 2, head: 3, ready: false });
    await expect(g.migrate({ action: "activate" })).rejects.toMatchObject({ status: 409 });
    expect(await g.migrate({ action: "step", limit: 128 })).toMatchObject({
      through: 3,
      total: 131,
      pending: 2,
      ready: false,
    });
    expect(await g.migrate({ action: "step", limit: 2 })).toMatchObject({
      through: 3,
      total: 131,
      pending: 0,
      ready: true,
    });
    expect(await g.migrate({ action: "activate" })).toMatchObject({ state: "active", head: 3 });
  } finally {
    await g.close();
  }
}, 30000);
