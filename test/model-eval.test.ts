import { expect, test } from "bun:test";
import { options } from "../scripts/evaluate-models";
import { selection, forecast } from "../scripts/model-eval/plan";
import { evaluate } from "../scripts/model-eval/run";
import type { Workload } from "../scripts/model-eval/corpus";
import { baseline } from "../scripts/model-eval/ranking";
import { createEmbedder } from "../src/embed-model";

const work: Workload = {
  qa: [{ scope: "privateScope", question: "Atlas owner", documents: ["Atlas", "owner", "decoy", "Birch"] }],
  updates: [{ scope: "other", id: "hidden", question: "old owner", passage: "The owner changed." }],
  gold: new Map([["privateScope", { dataset: "synthetic", type: "test", abstain: false, relevant: [3] }]]),
  deprecated: new Map([["hidden", true]]),
};
const settings = { apiKey: "key", timeoutMs: 3000, maxCalls: 41, repeat: 1 };
const trio = "perplexity/pplx-embed-v2-context-9b,mongodb/rerank-3-lite,typesafe/jev-1.16";

function stub() {
  const calls: { url: string; body: any }[] = [];
  const fetcher = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      calls.push({ url: String(url), body });
      if (init?.redirect !== "error" || init?.method !== "POST") throw new Error("unexpected transport");
      const usage = { input_tokens: 12, output_tokens: 0, cost: 0.00001 };
      if (body.input) {
        const values: string[] = body.input.flat();
        return Response.json({
          data: values
            .map((v, index) => ({ index, embedding: v === "Birch" || v === "Atlas owner" ? [1, 0] : [0, 1] }))
            .reverse(),
          usage,
        });
      }
      if (body.questions) {
        const key = Object.keys(body.questions)[0]!;
        return Response.json({ answers: { [key]: { type: "noul", noul: 0.95 } }, usage });
      }
      return Response.json({
        model: body.model,
        results: body.documents.map((d: string, index: number) => ({
          index,
          relevance_score: d === "Birch" ? 1 : 0,
        })),
        usage,
      });
    },
    { preconnect: fetch.preconnect },
  );
  return { fetcher, calls };
}

test("all shortlist IDs use their intended adapters and expose no labels or credentials", async () => {
  const variants = await selection();
  expect(variants).toHaveLength(24);
  const plan = forecast(variants, work);
  expect(plan.calls).toBe(41);
  expect(plan.models.every((x) => x.usdPerMillionInput !== null)).toBe(true);
  const { fetcher, calls } = stub();
  const run = await evaluate(work, variants, settings, fetcher);
  expect(run.sent).toBe(41);
  expect(run.results.filter((r) => !r.complete).map((r) => r.models)).toEqual([]);
  expect(calls.filter((x) => x.url.endsWith("/embeddings"))).toHaveLength(18);
  expect(calls.filter((x) => x.url.endsWith("/decisions"))).toHaveLength(16);
  expect(calls.filter((x) => x.url.endsWith("/rerank"))).toHaveLength(7);
  expect(JSON.stringify(calls)).not.toMatch(/privateScope|hidden|abstain|relevant/);
  expect(JSON.stringify(run)).not.toMatch(/Birch|Atlas owner|The owner changed/);
  for (const r of run.results) expect(r.billedUsd).toBeCloseTo(r.expected * 0.00001, 9);
  const reranker = run.results.find((r) => r.models.includes("mongodb/rerank-3"))!;
  expect(reranker.quality.ranking.at1.recall).toBe(1);
  expect(baseline(work).quality.ranking.at1.recall).toBe(0);
  const classifier = run.results.find((r) => r.models.includes("typesafe/jev-1.16"))!;
  expect(classifier.quality.sufficiency?.falsePositiveRate).toBe(1);
  expect(classifier.quality.deprecation?.accuracy).toBe(1);
});

test("a frozen pipeline embeds each scope once, separates query time and counts each case once", async () => {
  const { fetcher, calls } = stub();
  const variants = await selection(trio, true);
  const run = await evaluate(work, variants, { ...settings, repeat: 3 }, fetcher);
  expect(run.sent).toBe(13);
  expect(calls[0]!.body.input).toEqual([work.qa[0]!.documents]);
  expect(calls[0]!.body.input_type).toBe("document");
  expect(calls[1]!.body.input_type).toBe("query");
  expect(calls[1]!.body.input).toEqual(["Atlas owner"]);
  expect(JSON.parse(calls[3]!.body.state).evidence[0]).toBe("Birch");
  const result = run.results[0]!;
  expect(result.onlineLatency.n).toBe(3);
  expect(result.dimensions).toBe(2);
  expect(result.usdPerThousandQueries).toBeCloseTo(0.03, 9);
  expect(result.pairedVsBM25?.ndcg4.n).toBe(1);
  expect(result.quality.dense?.at1.recall).toBe(1);
  expect(result.quality.sufficiency).toMatchObject({ n: 1, accuracy: 1 });
  expect(result.quality.deprecation?.n).toBe(1);
  expect(result.breakdown.map((s) => s.calls)).toEqual([1, 3, 3, 3, 3]);
});

test("a missing, too-small or invalid budget never starts a paid sweep", async () => {
  expect(options([]).live).toBe(false);
  expect(() => options(["--live", "--tier", "smoke"])).toThrow();
  expect(() => options(["--live", "--tier", "core", "--max-calls", "0"])).toThrow();
  expect(() => options(["--live", "--baseline"])).toThrow();
  await expect(selection("bogus/model")).rejects.toThrow();
  await expect(selection("cohere/embed-5-pro,cohere/embed-5-fast", true)).rejects.toThrow();
  const { fetcher, calls } = stub();
  await expect(evaluate(work, await selection(), { ...settings, maxCalls: 40 }, fetcher)).rejects.toThrow();
  expect(calls).toHaveLength(0);
});

test("billing denial stops the sweep and missing usage never masquerades as free inference", async () => {
  const denied = Object.assign(async () => new Response("private", { status: 402 }), {
    preconnect: fetch.preconnect,
  });
  const run = await evaluate(work, await selection(), settings, denied);
  expect(run.sent).toBe(1);
  expect(run.halted).toBeTrue();
  expect(run.results.every((r) => !r.complete && r.billedUsd === null)).toBeTrue();
  const unmetered = Object.assign(
    async () =>
      Response.json({
        model: "mongodb/rerank-3",
        results: [0, 1, 2, 3].map((index) => ({ index, relevance_score: 1 })),
      }),
    { preconnect: fetch.preconnect },
  );
  const result = await evaluate(work, await selection("mongodb/rerank-3"), settings, unmetered);
  expect(result.results[0]!.complete).toBeTrue();
  expect(result.results[0]!.billedUsd).toBeNull();
});

test("contextual document attention is opt-in and does not mix unrelated assertions", async () => {
  const { fetcher, calls } = stub();
  const embed = createEmbedder({ model: trio.split(",")[0]!, apiKey: "mock", timeoutMs: 2500 }, fetcher);
  await embed(["x", "y"]);
  expect(calls[0]!.body.input).toEqual([["x"], ["y"]]);
  expect(calls[0]!.body).not.toHaveProperty("dimensions");
});
