import { afterEach, expect, test } from "bun:test";
import { Graph, proof } from "../src/graph";
import type { Inference } from "../src/types";

const at = "2026-05-01";
const query = { at, query: "Alice", semantic: "strict" };
const publicOnly = ["public"];
const cleared = ["public", "restricted"];
const vectors: Inference["embed"] = async (texts) =>
  texts.map((t) => (t.includes("Atlas") ? [1, 0] : [0, 1]));
let db: Graph | undefined;
afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function setup(embed = vectors) {
  db = await Graph.open({
    endpoint: "mem://",
    graph: "retrieval",
    model: "offline",
    dimensions: 2,
    allowedScopes: publicOnly,
    inference: { embed, extract: async () => [] },
  });
  await db.release({
    operation: "release",
    base: 0,
    catalog: {
      mode: "fixed",
      predicates: [
        { id: "employer", aliases: ["worksAt"], kind: "entity", cardinality: "one" },
        { id: "owns", kind: "entity", cardinality: "set" },
      ],
    },
  });
  return db;
}

function publication(
  base: number,
  entity: string,
  scope = "public",
  overrides: {
    subject?: string;
    predicate?: string;
    validFrom?: string;
    validTo?: string;
    action?: "replace";
  } = {},
) {
  const text = [overrides.subject ?? "Alice", overrides.predicate ?? "works at", entity].join(" ");
  return {
    operation: "op" + base,
    base,
    scope,
    source: { id: "source" + base, revision: "1", family: "test", text },
    claims: [
      {
        subject: "Alice",
        predicate: "worksAt",
        value: { entity },
        validFrom: "2026-01-01",
        start: 0,
        end: text.length,
        ...overrides,
      },
    ],
  };
}

test("a late vector cannot reopen a corrected assertion, but retry can embed its history", async () => {
  let corrected = false;
  const graph = await setup(async (texts) => {
    if (!corrected) {
      // Interleave the correction after job selection but before the worker writes its vector.
      await db!.publish(publication(2, "Birch", "public", { action: "replace" }));
      corrected = true;
    }
    return vectors(texts);
  });
  await graph.publish(publication(1, "Atlas"));
  expect(await graph.embeddings.drain()).toBe(0);
  expect(corrected).toBe(true);
  await expect(graph.query({ ...query, k: 2 }, publicOnly)).rejects.toThrow("coverage incomplete");
  expect(await graph.embeddings.drain()).toBe(2);
  const old = await graph.query({ ...query, k: 2 }, publicOnly);
  const now = await graph.query(query, publicOnly);
  expect(old.semanticUsed).toBe(true);
  expect(old.hits.flatMap((hit) => hit.segments.map((s) => proof(s).value))).toEqual([{ entity: "Atlas" }]);
  expect(now.hits.flatMap((hit) => hit.segments.map((s) => proof(s).value))).toEqual([{ entity: "Birch" }]);
  expect(proof(old.hits[0]!.segments[0]!)).not.toHaveProperty("knownTo");
});

test("retry honors allowed scopes, strict coverage is checked only over visible versions", async () => {
  const batches: string[][] = [];
  let unavailable = true;
  const graph = await setup(async (texts) => {
    batches.push(texts);
    if (unavailable) throw new Error("offline");
    return vectors(texts);
  });
  await graph.publish(publication(1, "Atlas"));
  await graph.publish(publication(2, "Secret", "restricted", { subject: "Bob" }));
  expect(await graph.embeddings.drain()).toBe(0);
  const [jobs] = await graph.db.query<[{ domain: string; attempts: number; retryAt: number }[]]>(
    "SELECT domain, attempts, retryAt FROM kg_search ORDER BY domain",
  );
  expect(jobs.map((j) => j.attempts)).toEqual([1, 0]);
  expect(jobs[0]!.retryAt).toBeGreaterThan(0);
  await expect(graph.query(query, publicOnly)).rejects.toThrow("coverage incomplete");
  // Make the failed job due without sleeping or changing the host clock.
  await graph.db.query("UPDATE kg_search SET retryAt = 0 WHERE attempts = 1");
  unavailable = false;
  expect(await graph.embeddings.drain()).toBe(1);
  expect(await graph.embeddings.drain()).toBe(0);
  expect(await graph.query(query, publicOnly)).toMatchObject({ coverage: "complete", semanticUsed: true });
  expect(await graph.query({ ...query, semantic: "auto" }, cleared)).toMatchObject({
    coverage: "partial",
    semanticUsed: true,
  });
  await expect(graph.query(query, cleared)).rejects.toThrow("coverage incomplete");
  expect(batches.flat().join(" ")).not.toContain("Secret");
  unavailable = true;
  await expect(graph.query(query, publicOnly)).rejects.toThrow("Query encoder unavailable");
  const lexical = await graph.query({ ...query, semantic: "auto" }, publicOnly);
  expect(lexical.semanticUsed).toBe(false);
  expect(lexical.hits).toHaveLength(1);
});

test("directed path proofs respect aliases, permissions and the shared valid interval", async () => {
  const graph = await setup();
  await graph.publish(publication(1, "Atlas", "public", { validTo: "2026-06-01" }));
  const parent = publication(2, "Atlas", "restricted", {
    subject: "Parent",
    predicate: "owns",
    validFrom: "2026-04-01",
  });
  await graph.publish(parent);
  const request = {
    start: "Alice",
    end: "Parent",
    from: "2026-01-01",
    to: "2027-01-01",
    steps: [
      { predicate: "worksAt", direction: "out" },
      { predicate: "owns", direction: "in" },
    ],
  };
  expect((await graph.path(request, publicOnly)).paths).toEqual([]);
  expect((await graph.path({ ...request, k: 2 }, cleared)).paths).toEqual([]);
  expect((await graph.path({ ...request, to: "2026-04-01" }, cleared)).paths).toEqual([]);
  const result = await graph.path(request, cleared);
  expect(result.partial).toBe(false);
  expect(result.paths).toHaveLength(1);
  const path = result.paths[0]!;
  expect(path.nodes).toEqual(["Alice", "Atlas", "Parent"]);
  expect([path.from, path.to]).toEqual(["2026-04-01", "2026-06-01"].map(Date.parse));
  const certificates = path.edges.map(proof);
  expect(new Set(certificates.map((c) => c.id)).size).toBe(2);
  expect(certificates.map((c) => c.evidence[0]!.quote)).toEqual(["Alice works at Atlas", parent.source.text]);
});

test("nonmatching rivals survive lexical selection as disputes, higher authority suppresses the loser", async () => {
  const graph = await setup();
  await graph.publish(publication(1, "Atlas"));
  await graph.publish(publication(2, "Birch", "restricted"));
  const request = { at, query: "Atlas", semantic: "off", limit: 1 };
  const tied = await graph.query(request, cleared);
  expect(tied.hits).toHaveLength(1);
  expect(tied.disputes.map((s) => s.version.value)).toEqual(
    expect.arrayContaining([{ entity: "Atlas" }, { entity: "Birch" }]),
  );
  await graph.publish({ ...publication(3, "Birch", "restricted"), authority: 1 });
  expect((await graph.query(request, cleared)).hits).toHaveLength(0);
  const lower = await graph.query(request, publicOnly);
  expect(lower.disputes).toEqual([]);
  expect(lower.hits).toHaveLength(1);
  const inverse = { start: "Atlas", at, steps: [{ predicate: "employer", direction: "in" }] };
  expect((await graph.path(inverse, cleared)).paths).toHaveLength(0);
  expect((await graph.path(inverse, publicOnly)).paths).toHaveLength(1);
  expect((await graph.path({ ...inverse, k: 2 }, cleared)).paths).toHaveLength(1);
});

test("a replacement during query encoding cannot mix revisions in one response", async () => {
  let committed = false;
  const graph = await setup(async (texts) => {
    if (texts[0] === "machine" && !committed) {
      await db!.publish(publication(2, "Birch", "public", { action: "replace" }));
      committed = true;
    }
    return vectors(texts);
  });
  await graph.publish(publication(1, "Atlas"));
  expect(await graph.embeddings.drain()).toBe(1);
  const response = await graph.query({ query: "machine", semantic: "strict", at }, publicOnly);
  expect(committed).toBe(true);
  expect(response.k).toBe(2);
  expect(response.hits[0]!.segments[0]!.version.value).toEqual({ entity: "Atlas" });
  const latest = await graph.query({ subject: "Alice", at }, publicOnly);
  expect(latest.k).toBe(3);
  expect(latest.hits[0]!.segments[0]!.version.value).toEqual({ entity: "Birch" });
});
