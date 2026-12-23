import { afterEach, expect, test } from "bun:test";
import { Graph, type GraphConfig } from "../src/graph";

const scopes = ["public"];
const query = { question: "Find Atlas", at: "2026-05-15" };
const both = { ...query, rerank: true, decision: "shadow" };
const usage = { inputTokens: 5, outputTokens: 1, costUsd: 0.001 };
const unknownUsage = { inputTokens: null, outputTokens: null, costUsd: null };
let g: Graph;
afterEach(async () => await g?.close());

async function setup(overrides: Partial<GraphConfig> = {}) {
  const ranked: string[][] = [];
  const scored: string[][] = [];
  g = await Graph.open({
    graph: "evidence",
    endpoint: "mem://",
    model: "fixture",
    dimensions: 2,
    allowedScopes: [],
    askScopes: scopes,
    reranker: async (_, texts) => {
      ranked.push(texts);
      return { output: texts.map((_, i) => i).reverse(), usage };
    },
    decisionModel: async (_, texts) => {
      scored.push(texts);
      return { output: 0.01, usage };
    },
    ...overrides,
  });
  await g.release({
    base: 0,
    operation: "schema",
    catalog: { mode: "fixed", predicates: [{ id: "owner", kind: "entity", cardinality: "one" }] },
  });
  await put("Atlas North", "Alice");
  await put("Atlas South", "Bob");
  return { ranked, scored };
}

async function put(subject: string, entity: string) {
  const base = (await g.catalog()).k;
  const text = subject + " owner " + entity + ".";
  await g.publish({
    base,
    operation: "publish-" + base,
    scope: "public",
    authority: 1,
    source: { id: "source-" + base, revision: "1", family: "registry", text },
    claims: [
      { subject, predicate: "owner", value: { entity }, validFrom: "2026-01-01", start: 0, end: text.length },
    ],
  });
}

test("optional models default off and shadow probability cannot suppress reranked evidence", async () => {
  const { ranked, scored } = await setup();
  const baseline = await g.ask(query, scopes);
  expect(baseline.trace.modelCalls).toEqual([]);
  expect(ranked).toEqual([]);
  expect(scored).toEqual([]);
  expect(baseline.citations).toHaveLength(2);
  const result = await g.ask({ ...both, limit: 1 }, scopes);
  const promoted = baseline.citations[1]!;
  expect(ranked[0]).toHaveLength(2);
  expect(scored).toEqual([[ranked[0]![1]!]]);
  expect(result.answer).toContain(promoted.subject);
  expect(result.citations).toEqual([{ ...promoted, id: 1 }]);
  expect(result.claims[0]!.citationIds).toEqual([1]);
  expect(result.trace.modelCalls).toMatchObject([
    { stage: "rerank", outcome: "applied" },
    { stage: "decision", outcome: "shadow", probability: 0.01 },
  ]);
  expect(result.trace.usage).toEqual({ inputTokens: 10, outputTokens: 2, costUsd: 0.002 });
});

test("exact matches stay first and outside the rerank pool", async () => {
  const { ranked } = await setup();
  await put("Atlas", "Carol");
  const result = await g.ask({ ...query, rerank: true }, scopes);
  expect(ranked[0]).toHaveLength(2);
  expect(ranked[0]!.join(" ")).not.toContain("Carol");
  expect(result.citations[0]!.subject).toBe("Atlas");
});

test("each optional model requires allowed scopes and a fresh grant", async () => {
  const { ranked, scored } = await setup();
  for (const option of [{ rerank: true }, { decision: "shadow" }]) {
    const input = { ...query, ...option };
    await expect(g.ask(input, ["public", "restricted"])).rejects.toMatchObject({ status: 403 });
    let checks = 0;
    await expect(
      g.ask(input, scopes, {
        authorize: async () => {
          if (++checks > 1) throw new Error("grant revoked");
        },
      }),
    ).rejects.toThrow("grant revoked");
  }
  expect(ranked).toEqual([]);
  expect(scored).toEqual([]);
});

test("invalid rankings and failed requests preserve evidence and report unknown usage", async () => {
  let attempt = 0;
  await setup({
    reranker: async () => {
      if (attempt++ === 0) return { output: [1, 1], usage };
      throw new Error("offline");
    },
    decisionModel: async () => ({ output: NaN, usage }),
  });
  const baseline = await g.ask(query, scopes);
  for (const input of [{ ...query, rerank: true }, both]) {
    const result = await g.ask(input, scopes);
    expect(result.answer).toBe(baseline.answer);
    expect(result.citations).toEqual(baseline.citations);
    expect(result.trace.usage).toEqual(unknownUsage);
    expect(result.trace.modelCalls.map((c) => c.stage)).toEqual(
      input === both ? ["rerank", "decision"] : ["rerank"],
    );
    for (const call of result.trace.modelCalls) {
      expect(call).toMatchObject({ outcome: "fallback", usage: unknownUsage });
    }
  }
});

test("a disputed lookup bypasses scoring and preserves both sources despite limit one", async () => {
  const { ranked, scored } = await setup();
  await put("Atlas North", "Carol");
  const result = await g.ask({ ...both, question: "Who owns Atlas North?", limit: 1 }, scopes);
  expect(result.status).toBe("conflict");
  expect(result.citations.map((c) => c.quote).sort()).toEqual([
    "Atlas North owner Alice.",
    "Atlas North owner Carol.",
  ]);
  expect(ranked).toEqual([]);
  expect(scored).toEqual([]);
});
