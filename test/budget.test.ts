import { expect, test } from "bun:test";
import { initialPool, expandPool } from "../src/budget";
import { Graph } from "../src/graph";

test("budgets preserve fixed requests, respect the requested count and cap adaptive retries", () => {
  expect(initialPool("fixed", 320, 10)).toBe(320);
  expect(initialPool("adaptive", 320, 10)).toBe(160);
  expect(initialPool("adaptive", 320, 10, "person")).toBe(128);
  expect(initialPool("adaptive", 1, 50)).toBe(50);
  const s = {
    mode: "adaptive" as const,
    baseline: 320,
    pool: 160,
    limit: 10,
    hits: 10,
    more: true,
    boundary: false,
    close: false,
  };
  expect(expandPool(s)).toBeUndefined();
  expect(expandPool({ ...s, close: true })).toEqual({ pool: 320, reason: "close-scores" });
  expect(expandPool({ ...s, mode: "fixed", boundary: true })).toBeUndefined();
  expect(expandPool({ ...s, pool: 320, boundary: true })).toEqual({ pool: 640, reason: "boundary" });
  expect(expandPool({ ...s, pool: 640, boundary: true })).toBeUndefined();
  expect(expandPool({ ...s, pool: 1600, hits: 1 })).toEqual({ pool: 2048, reason: "underfilled" });
  expect(expandPool({ ...s, pool: 2048, hits: 1 })).toBeUndefined();
  expect(expandPool({ ...s, hits: 1, more: false })).toBeUndefined();
});

const scopes = ["public"],
  at = "2026-05-15";
async function open(encode: (text: string) => number[]) {
  const g = await Graph.open({
    graph: "adaptive",
    endpoint: "mem://",
    dimensions: 4,
    indexDimensions: 2,
    model: "fixture",
    allowedScopes: scopes,
    inference: { embed: async (texts) => texts.map(encode), extract: async () => [] },
    budget: "adaptive",
    plan: "dual",
  });
  await g.release({
    operation: "schema",
    base: 0,
    catalog: { mode: "fixed", predicates: [{ id: "member", kind: "entity", cardinality: "set" }] },
  });
  return g;
}
async function insert(g: Graph, n: number) {
  const lines = Array.from({ length: n }, (_, i) => "Team member Person" + i + "\n");
  let text = "";
  const claims = lines.map((line, i) => {
    const start = text.length;
    text += line;
    return {
      subject: "Team",
      predicate: "member",
      value: { entity: "Person" + i },
      start,
      end: text.length - 1,
      validFrom: "2026-01-01",
    };
  });
  await g.publish({
    base: 1,
    scope: "public",
    operation: "members",
    source: { id: "roster", family: "org", revision: "1", text },
    claims,
  });
  const mapping = "Team changed to Unit.";
  await g.identify(
    {
      base: 2,
      operation: "rename",
      scope: "public",
      source: { id: "names", revision: "1", family: "org", text: mapping },
      links: [
        {
          entity: "Team",
          kind: "redirect",
          target: "Unit",
          validFrom: "2026-01-01",
          start: 0,
          end: mapping.length,
        },
      ],
    },
    scopes,
  );
  while (await g.embeddings.drain(64)) {}
  await g.indexes.sync();
}

test("adaptive routing uses direct scoring only when a subject slice fits in the probe", async () => {
  for (const n of [128, 129]) {
    const g = await open((text) => [1, 0, Number(/Person(\d+)/.exec(text)?.[1] ?? 0) / 100, 0]);
    try {
      await insert(g, n);
      const input = { query: "probe", subject: "Unit", at, semantic: "strict", limit: 3, candidates: 256 };
      const r = await g.query(input, scopes);
      expect(r.retrieval.budget).toBe("adaptive");
      expect(r.retrieval.used).toBe(n === 128 ? "exact" : "hnsw");
      expect(r.retrieval.route).toBe(n === 128 ? "small-subject" : undefined);
      expect(r.retrieval.fallback).toBeUndefined();
      expect(r.hits.every((h) => h.segments.every((s) => s.version.subject === "Unit"))).toBeTrue();
      const fixed = await g.query({ ...input, budget: "fixed" }, scopes);
      expect(fixed.retrieval).toMatchObject({ used: "hnsw", initialPool: 256, budget: "fixed" });
      const lexical = await g.ask({ question: "Find Unit", at, budget: "fixed" }, scopes);
      expect(lexical.trace.reads[0]?.retrieval).toMatchObject({ budget: "fixed", used: "lexical" });
      await expect(g.query({ ...input, budget: "unbounded" }, scopes)).rejects.toThrow();
    } finally {
      await g.close();
    }
  }
}, 20_000);

test("a full-vector winner on the prefix boundary widens once without another encoding", async () => {
  let encodes = 0;
  const g = await open((text) => {
    if (text === "probe") {
      encodes++;
      return [1, 0, 1, 0];
    }
    if (text.includes("Person0")) return [1, 0, -1, 0];
    if (text.includes("Person1")) return [1, 0.1, -1, 0];
    if (text.includes("Person2")) return [1, 0.2, -1, 0];
    if (text.includes("Person3")) return [1, 0.3, 0.3, 0];
    return [1, 0.4, 1, 0];
  });
  try {
    await insert(g, 5);
    const input = { at, query: "probe", limit: 1, candidates: 4, semantic: "strict" };
    const r = await g.query(input, scopes);
    expect(r.retrieval).toMatchObject({
      used: "hnsw",
      passes: 2,
      initialPool: 4,
      pool: 8,
      expansions: ["boundary"],
      reconciled: 9,
    });
    expect(encodes).toBe(1);
    expect(r.hits[0]!.segments[0]!.version.value).toEqual({ entity: "Person4" });
    const exact = await g.query({ ...input, plan: "exact" }, scopes);
    expect(r.hits.map((h) => h.fact)).toEqual(exact.hits.map((h) => h.fact));
    const byHash = await g.query({ query: r.hits[0]!.fact, at, semantic: "off" }, scopes);
    expect(byHash.retrieval.fallback).toBe("projected-fact-id");
    expect(byHash.hits[0]?.exact).toBeTrue();
  } finally {
    await g.close();
  }
});
