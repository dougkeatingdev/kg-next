import { expect, test } from "bun:test";
import { Graph, proof } from "../src/graph";

const owner = { id: "owner", aliases: ["title"], kind: "entity", cardinality: "one" };
const may = { subject: "M", at: "2026-05-15" };
const year = { subject: "M", from: "2026-01-01", to: "2027-01-01" };
const basic = ["public"];
const cleared = ["public", "restricted"];

function report(operation: string, base: number, name = "Atlas", predicate = "owner") {
  return {
    operation,
    base,
    scope: "public",
    authority: 1,
    source: { id: operation, revision: "1", family: "registry", text: name },
    claims: [
      {
        subject: "M",
        predicate,
        value: { entity: name },
        validFrom: year.from,
        validTo: year.to,
        start: 0,
        end: name.length,
      },
    ],
  };
}

function release(mode = "fixed", base = 0, predicates = [owner]) {
  return { operation: "catalog-" + base, base, catalog: { mode, predicates } };
}

function scenario(graph: string, run: (g: Graph) => Promise<void>) {
  test(graph, async () => {
    const g = await Graph.open({
      graph,
      endpoint: "mem://",
      model: "test",
      dimensions: 2,
      allowedScopes: [],
      clockErrorMs: 60_000,
    });
    try {
      await run(g);
    } finally {
      await g.close();
    }
  });
}

scenario("replay_and_stale_slots", async (g) => {
  await g.release(release());
  const first = report("one", 1);
  const [receipt, replay] = await Promise.all([g.publish(first), g.publish(first)]);
  expect(receipt).toMatchObject({ graph: "replay_and_stale_slots", k: 2, catalog: 1, created: 1, closed: 0 });
  expect(replay).toEqual(receipt);
  await expect(g.publish(report("one", 1, "Birch"))).rejects.toThrow(/Operation ID/);
  await expect(g.publish(report("empty", 1, "Birch"))).rejects.toThrow(/Stale/);
  const race = await Promise.allSettled([g.publish(report("r1", 2)), g.publish(report("r2", 2))]);
  expect(race.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(await g.publish(first)).toEqual(receipt);
  expect((await g.catalog()).k).toBe(3);
  expect((await g.query(may, basic)).hits[0]!.segments).toHaveLength(2);
});

scenario("source_conflict_rollback", async (g) => {
  await g.release(release());
  await g.publish(report("one", 1));
  const bad = report("two", 2, "Birch");
  bad.source.id = "one";
  await expect(g.publish(bad)).rejects.toThrow(/Source revision/);
  expect((await g.catalog()).k).toBe(2);
  expect((await g.query(may, basic)).hits[0]!.segments[0]!.version.value).toEqual({ entity: "Atlas" });
  bad.source.revision = "2";
  expect((await g.publish(bad)).k).toBe(3);
  for (const table of ["kg_source", "kg_observation", "kg_assertion", "kg_arc", "kg_search"]) {
    const [rows] = await g.db.query<[unknown[]]>("SELECT id FROM " + table);
    expect(rows).toHaveLength(2);
  }
});

scenario("learned_seeded_fixed", async (g) => {
  expect((await g.catalog()).release.catalog).toEqual({ mode: "learned", predicates: [] });
  const initial = report("first", 0);
  const pending = await g.publish(initial);
  expect(pending.observations[0]!.disposition).toBe("provisional");
  expect(pending.created).toBe(0);
  expect((await g.review(basic)).candidates[0]).toMatchObject({
    predicate: "owner",
    families: 1,
    subjects: 1,
  });
  await g.release(release("seeded", 1));
  expect((await g.query(may, basic)).hits).toHaveLength(0);
  const request = { operation: "reinterpret", base: 2, observation: pending.observations[0]!.uid };
  await expect(g.replay(request, ["restricted"])).rejects.toThrow(/unavailable/);
  const promoted = await g.replay(request, basic);
  expect(await g.replay(request, basic)).toEqual(promoted);
  expect(promoted.observations[0]!.disposition).toBe("accepted");
  expect((await g.query({ ...may, k: 1 }, basic)).hits).toHaveLength(0);
  const unknown = report("missing", 3, "Acme", "manager");
  expect((await g.publish(unknown)).observations[0]!.disposition).toBe("provisional");
  await g.release(release("fixed", 4));
  const wrong = { ...unknown.claims[0], predicate: "owner", value: { scalar: true } };
  const result = await g.publish({
    ...unknown,
    operation: "fixed",
    base: 5,
    claims: [...unknown.claims, wrong],
  });
  expect(result.observations.map((o) => o.disposition)).toEqual(["quarantined", "quarantined"]);
  expect(result.created).toBe(0);
  expect((await g.review(basic)).observations).toHaveLength(4);
  expect((await g.review(["restricted"])).observations).toHaveLength(0);
});

scenario("catalog_history", async (g) => {
  await g.release(release());
  await g.publish(report("first", 1, "Atlas", "title"));
  await expect(g.release(release("fixed", 2, [{ ...owner, kind: "string" }]))).rejects.toThrow(
    /Existing IDs/,
  );
  await expect(g.release(release("fixed", 2, [{ ...owner, aliases: ["owner"] }]))).rejects.toThrow(
    /Duplicate/,
  );
  await g.release(release("fixed", 2, [{ ...owner, aliases: ["holder"] }]));
  const lookup = (predicate: string, k: number) => g.query({ ...may, predicate, k }, basic);
  expect((await lookup("title", 2)).hits[0]!.segments[0]!.version.predicate).toBe("owner");
  expect((await lookup("holder", 2)).hits).toHaveLength(0);
  expect((await lookup("title", 3)).hits).toHaveLength(0);
  expect((await lookup("holder", 3)).hits).toHaveLength(1);
  expect((await g.catalog(2)).release.k).toBe(1);
  await expect(g.catalog(4)).rejects.toThrow(/Unknown revision/);
});

scenario("corrected_ownership", async (g) => {
  await g.release(release());
  const first = await g.publish(report("initial", 1));
  const change = report("correction", 2, "Birch");
  const correction = await g.publish({
    ...change,
    authority: 2,
    claims: [{ ...change.claims[0], validFrom: "2026-04-01", validTo: "2026-07-01" }],
  });
  expect(correction).toMatchObject({ k: 3, closed: 1, created: 3 });
  const delta = await g.diff({ ...year, before: 2, after: 3 }, basic);
  expect(delta.count).toBe(1);
  expect(delta.changes[0]).toMatchObject({
    from: Date.parse("2026-04-01"),
    to: Date.parse("2026-07-01"),
    before: [{ value: { entity: "Atlas" } }],
    after: [{ value: { entity: "Birch" } }],
  });
  const prior = await g.query({ ...may, k: first.k }, basic);
  const evidence = proof(prior.hits[0]!.segments[0]!);
  expect(evidence).not.toHaveProperty("knownTo");
  expect(evidence.evidence[0]).toMatchObject({ observation: first.observations[0]!.uid, quote: "Atlas" });
  const at = async (date: string) =>
    (await g.query({ ...may, at: date }, basic)).hits[0]!.segments[0]!.version.value;
  expect(await at("2026-03-31T23:59:59.999Z")).toEqual({ entity: "Atlas" });
  expect(await at("2026-04-01T00:00:00Z")).toEqual({ entity: "Birch" });
  expect(await at(may.at)).toEqual({ entity: "Birch" });
  expect(await at("2026-07-01T00:00:00Z")).toEqual({ entity: "Atlas" });
  const timeline = await g.query(year, basic);
  expect(timeline.hits.map((h) => h.segments.length).sort()).toEqual([1, 2]);
  expect((await g.query({ ...year, throughout: true }, basic)).hits).toHaveLength(0);
  for (const table of ["kg_assertion", "kg_arc", "kg_search"]) {
    const [rows] = await g.db.query<[{ kf: number; kt: number }[]]>("SELECT kf, kt FROM " + table);
    expect(rows).toHaveLength(4);
    expect(rows.filter((r) => r.kf === 2)).toEqual([{ kf: 2, kt: 3 }]);
  }
});

scenario("scoped_dispute", async (g) => {
  await g.release(release());
  await g.publish(report("one", 1));
  const before = await g.query(year, basic);
  const other = { ...report("two", 2, "Birch"), scope: "restricted" };
  other.claims[0]!.validFrom = "2026-03-01";
  expect((await g.publish(other)).closed).toBe(0);
  expect((await g.query(year, basic)).hits).toEqual(before.hits);
  const tied = await g.query({ ...may, query: "Atlas", semantic: "off", limit: 1 }, cleared);
  expect(tied.disputes.map((s) => s.version.scope).sort()).toEqual(cleared);
  const stronger = { ...report("three", 3, "Birch"), scope: "restricted", authority: 2 };
  await g.publish(stronger);
  const filtered = { ...may, query: "Atlas", semantic: "off" };
  expect((await g.query(filtered, cleared)).hits).toHaveLength(0);
  expect((await g.query(filtered, basic)).hits).toHaveLength(1);
  expect((await g.query({ ...may, k: 3 }, cleared)).disputes).toHaveLength(2);
});

scenario("knowledge_cutoff", async (g) => {
  const asOf = new Date().toISOString();
  await g.release(release());
  await g.publish(report("new", 1));
  // The configured one-minute error allowance brackets both commits.
  await expect(g.query({ ...may, asOf }, basic)).rejects.toThrow(/Ambiguous commit time/);
  const cautious = await g.query({ ...may, asOf, conservative: true }, basic);
  expect(cautious).toMatchObject({ k: 0, uncertainty: { lower: 0, upper: 2 }, hits: [] });
  const later = await g.query({ ...may, asOf: new Date(Date.now() + 120_000).toISOString() }, basic);
  expect(later.k).toBe(2);
  expect(later.hits).toHaveLength(1);
  await expect(g.query({ ...may, asOf, k: 2 }, basic)).rejects.toThrow(/one knowledge coordinate/);
});

scenario("retraction_and_reinstatement", async (g) => {
  await g.release(release());
  await g.publish(report("one", 1));
  const retract = report("withdrawal", 2);
  const command = { ...retract, claims: [{ ...retract.claims[0], action: "retract" }] };
  await g.publish(command);
  expect((await g.query(may, basic)).hits).toHaveLength(0);
  await g.publish(report("again", 3, "Birch"));
  expect((await g.query(may, basic)).hits[0]!.segments[0]!.version.value).toEqual({ entity: "Birch" });
  expect((await g.query({ ...may, k: 3 }, basic)).hits).toHaveLength(0);
  const [jobs] = await g.db.query<[{ kf: number }[]]>("SELECT kf FROM kg_search ORDER BY kf");
  expect(jobs).toEqual([{ kf: 2 }, { kf: 4 }]);
});
