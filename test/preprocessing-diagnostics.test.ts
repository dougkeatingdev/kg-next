import { expect, test } from "bun:test";
import { stageSchema } from "../src/contracts";
import { modelUsage } from "../src/model-usage";
import { ChunkCache } from "../scripts/preprocessing/cache";
import { metered } from "../scripts/preprocessing/live";
import { planCase } from "../scripts/preprocessing/plan";
import { fill } from "../scripts/preprocessing/run";

function plan(text: string) {
  const request = stageSchema.parse({
    operation: "go",
    scope: "qa",
    source: { id: "source", family: "qa", text, revision: "1" },
  });
  return planCase({ request }, "packed", "mock");
}

test("failure counts use fixed labels and separate saturation from rejected extractions", async () => {
  const errors = [
    new Error("Observation lacks a unique verbatim source span"),
    new Error("Invalid observation interval"),
    new Error("Invalid extraction response"),
    new Error("Extraction timed out"),
    new DOMException("private prompt", "TimeoutError"),
    new Error("OpenRouter extraction failed"),
    new Error("Invalid extraction response: private response"),
    "private provider error",
  ];
  const plans = [...errors.map((_, i) => String(i)), "invalid", "full", "success"].map((s) =>
    plan("private " + s),
  );
  const cache = new ChunkCache("unused");
  cache.get = async () => undefined;
  const saved: string[] = [];
  cache.put = async (key) => { saved.push(key); };
  const { stats } = await fill(plans, cache, 3, {
    maxCalls: plans.length,
    async extract({ text }) {
      if (text === "private success") return [];
      if (text === "private invalid") return Array(1).fill({});
      if (text === "private full") return Array(100).fill({});
      throw errors[Number(text.slice(8))];
    },
  });
  expect(stats.failed).toBe(9);
  expect(stats.saturated).toBe(1);
  expect(stats.failureCounts).toEqual({
    grounding: 1, interval: 1, invalidResponse: 1, timeout: 2, generation: 1, invalidRows: 1, unknown: 2,
  });
  expect(JSON.stringify(stats)).not.toContain("private");
  expect(saved).toEqual([plans.at(-1)!.chunks[0]!.key]);
});

test("usage coverage distinguishes missing fields, zero cost and unsent checkpoints", async () => {
  const transport = Object.assign(async () => Response.json({}), { preconnect: fetch.preconnect });
  const meter = metered(3, transport);
  const extract = meter.extract({
    async extract(text) {
      await meter.request("https://openrouter.ai/api/v1/chat/completions");
      if (text === "A") meter.onUsage(modelUsage({ cost: 0 }, { inputTokens: 5, outputTokens: 0 }));
      if (text === "B") meter.onUsage(modelUsage(null, { inputTokens: 7, outputTokens: 4 }));
      return [];
    },
  });
  const plans = ["A", "B", "C", "D"].map(plan);
  for (const { request, chunks } of plans.slice(0, 3))
    await extract({ key: chunks[0]!.key, text: request.source.text, predicates: [] });
  expect(meter.report()).toMatchObject({
    sent: 3, reported: 2, inputTokens: null, outputTokens: null, costUsd: null,
    usageCoverage: {
      inputTokens: { known: 2, missing: 1, knownSubtotal: 12 },
      outputTokens: { known: 1, missing: 2, knownSubtotal: 4 },
      costUsd: { known: 1, missing: 2, knownSubtotal: 0 },
    },
  });
  expect(meter.report([plans[0]!]).costUsd).toBe(0);
  expect(meter.report(plans.slice(0, 2)).inputTokens).toBe(12);
  expect(meter.report([...plans, ...plans]).usageCoverage.inputTokens.missing).toBe(2);
  expect(meter.report(plans.slice(2)).usageCoverage.costUsd).toEqual({
    known: 0, missing: 2, knownSubtotal: null,
  });
});
