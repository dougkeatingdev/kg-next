import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { stageSchema } from "../src/contracts";
import type { Extraction } from "../src/types";
import { createInference } from "../src/inference";
import { options } from "../scripts/preprocess";
import { ChunkCache } from "../scripts/preprocessing/cache";
import { loadTier, tiers } from "../scripts/preprocessing/input";
import { agreement, metered } from "../scripts/preprocessing/live";
import { planCase, summarize, profiles } from "../scripts/preprocessing/plan";
import { fill, stageBatch, stagePrepared } from "../scripts/preprocessing/run";

let dir: string;
let cache: ChunkCache;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kg-preprocess-"));
  cache = new ChunkCache(dir);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const quote = "Ava met Ann.";
function fixture(scope: string, text = quote, revision = "1") {
  return {
    request: stageSchema.parse({
      operation: "go",
      scope,
      source: { id: "source", family: "qa", text, revision },
    }),
  };
}
function example(text: string): Extraction[] {
  const start = text.indexOf(quote);
  return start < 0
    ? []
    : [
        {
          start,
          end: start + quote.length,
          quote,
          negative: false,
          subject: "Ava",
          predicate: "met",
          value: { entity: "Ann" },
          validFrom: null,
          validTo: null,
        },
      ];
}

test("network mode requires explicit tier and budget, and replay cannot spend", () => {
  expect(options([])).toMatchObject({ live: false, maxCalls: 0 });
  for (const args of [
    ["--live"],
    ["--live", "--tier", "smoke"],
    ["--live", "--replay"],
    ["--workers", "9"],
    ["--replay", "--max-calls", "1"],
    ["--live", "--tier", "smoke", "--max-calls", "0"],
    ["--live", "--tier", "smoke", "--max-calls", "10", "--timeout-ms", "120001"],
  ])
    expect(() => options(args)).toThrow();
  expect(options(["--live", "--tier", "smoke", "--profile", "both", "--max-calls", "23"])).toMatchObject({
    profile: "both",
    live: true,
    maxCalls: 23,
  });
});

test("shares identical inputs only within a scope, model, revision and catalog", async () => {
  const x = fixture("qa");
  const original = planCase(x, "baseline", "a");
  const packed = planCase(x, "packed", "a");
  expect(original.chunks).toEqual(packed.chunks);
  expect(original.request.operation).not.toBe(packed.request.operation);
  const plans = [
    original,
    packed,
    planCase(x, "packed", "b"),
    planCase(fixture("other"), "packed", "a"),
    planCase(fixture("qa", quote, "2"), "packed", "a"),
    planCase(fixture("qa", quote + "!"), "packed", "a"),
  ];
  expect(summarize(plans).calls).toBe(5);
  const result = await fill([original, packed], cache, 2, {
    maxCalls: 5,
    extract: async (job) => example(job.text),
  });
  expect(result.stats).toMatchObject({ hits: 0, attempted: 1 });
  const replay = await fill([packed], new ChunkCache(dir), 1);
  expect(replay.stats).toMatchObject({ hits: 1, attempted: 0, deferred: 0 });
  const draft = await stagePrepared(packed, replay.rows);
  expect(draft.proposals).toHaveLength(1);
  expect(draft.proposals[0]!.validFrom).toBeNull();
});

test("failure, saturation and budget skips retry just the missing windows", async () => {
  const cases = ["one", "two", "three", "four"].map((s) => planCase(fixture(s), "packed", "mock"));
  let index = 0;
  const initial = await fill(cases, cache, 2, {
    maxCalls: 3,
    extract: async () => {
      switch (index++) {
        case 0:
          return [];
        case 1:
          throw new Error("provider failure");
        default:
          return Array(100).fill(example(quote)[0]);
      }
    },
  });
  expect(initial.stats).toMatchObject({ attempted: 3, failed: 1, saturated: 1, deferred: 1 });
  await expect(stagePrepared(cases[1]!, initial.rows)).rejects.toThrow("Incomplete");
  let active = 0,
    peak = 0;
  const resumed = await fill(cases, cache, 2, {
    maxCalls: 4,
    extract: async (job) => {
      peak = Math.max(peak, ++active);
      await Bun.sleep(3);
      active--;
      return example(job.text);
    },
  });
  expect(peak).toBe(2);
  expect(resumed.stats).toMatchObject({ hits: 1, attempted: 3, deferred: 0 });
  const drafts = await stageBatch(cases, resumed.rows, 2);
  expect(drafts.map((d) => [d.scope, d.proposals.length])).toEqual([
    ["one", 0],
    ["two", 1],
    ["three", 1],
    ["four", 1],
  ]);
});

test("preserves UTF-16 evidence and coalesces overlap through real graph staging", async () => {
  const text = "x".repeat(11750) + "📌" + quote + " " + "y".repeat(11000);
  const plans = profiles.map((p) => planCase(fixture("qa", text), p, "mock"));
  const { rows, stats } = await fill(plans, cache, 3, {
    maxCalls: 3,
    extract: async (job) => example(job.text),
  });
  expect(stats.attempted).toBe(3);
  const a = await stagePrepared(plans[0]!, rows),
    b = await stagePrepared(plans[1]!, rows);
  expect(a.proposals[0]).toMatchObject({ start: 11752, quote, chunks: [0, 1] });
  expect(b.proposals[0]).toMatchObject({ start: 11752, quote, chunks: [0] });
  expect(agreement([a], [b])).toEqual({ paired: 1, shared: 1, baselineOnly: 0, packedOnly: 0 });
});

function mockRouter(limit: number) {
  let calls = 0;
  const transport = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      calls++;
      const req = new Request(url, init);
      const body = JSON.parse(await req.text());
      expect(body.usage.include).toBe(true);
      const message = { role: "assistant", content: JSON.stringify({ observations: [] }) };
      const choice = { index: 0, finish_reason: "stop" };
      const usage = { prompt_tokens: 100, completion_tokens: 7, total_tokens: 107, cost: 0.0004 };
      if (body.stream)
        return new Response(
          `data: ${JSON.stringify({ choices: [{ ...choice, delta: message }], usage })}\n\ndata: [DONE]\n\n`,
          { headers: { "Content-Type": "text/event-stream" } },
        );
      return Response.json({ choices: [{ ...choice, message }], usage });
    },
    { preconnect: fetch.preconnect },
  );
  const meter = metered(limit, transport);
  const inference = createInference(
    {
      apiKey: "offline",
      chatModel: "fixture/chat",
      embeddingModel: "unused",
      dimensions: 2,
      timeoutMs: 5000,
    },
    meter.request,
    meter.onUsage,
  );
  return { meter, inference, count: () => calls };
}

test("Mastra requests have a hard HTTP cap and report measured provider usage once per distinct input", async () => {
  const { meter, inference, count } = mockRouter(1);
  const plans = profiles.map((p) => planCase(fixture("qa"), p, "fixture/chat"));
  const { stats } = await fill(plans, cache, 2, { maxCalls: 1, extract: meter.extract(inference) });
  expect(stats.failed).toBe(0);
  expect(count()).toBe(1);
  expect(meter.report()).toMatchObject({
    sent: 1,
    reported: 1,
    inputTokens: 100,
    outputTokens: 7,
    costUsd: 0.0004,
  });
  for (const plan of plans) expect(meter.report([plan]).costUsd).toBe(0.0004);
  const other = planCase(fixture("other"), "packed", "fixture/chat");
  expect(meter.report([other]).costUsd).toBeNull();
  await expect(
    meter.extract({
      async extract() {
        await meter.request("https://openrouter.ai/api/v1/chat/completions");
        return [];
      },
    })({ key: "another", text: quote, predicates: [] }),
  ).rejects.toThrow("blocked");
  expect(count()).toBe(1);
});

test.skipIf(!existsSync("data/mixed-corpus/smoke/documents.jsonl"))(
  "paired smoke stages both sets of drafts with just 23 simulated requests and then replays offline",
  async () => {
    const { meter, inference, count } = mockRouter(23);
    const corpus = await loadTier("smoke");
    const baseline = corpus.map((c) => planCase(c, "baseline", "fixture/chat"));
    const packed = corpus.map((c) => planCase(c, "packed", "fixture/chat"));
    const plans = [...baseline, ...packed];
    const { stats } = await fill(plans, cache, 4, { maxCalls: 23, extract: meter.extract(inference) });
    expect(stats).toMatchObject({ attempted: 23, failed: 0, deferred: 0 });
    expect(meter.report(baseline)).toMatchObject({ sent: 19, inputTokens: 1900 });
    expect(meter.report(packed)).toMatchObject({ sent: 15, inputTokens: 1500 });
    expect(meter.report()).toMatchObject({ sent: 23, inputTokens: 2300 });
    const replay = await fill(plans, new ChunkCache(dir), 4);
    expect(replay.stats).toMatchObject({ hits: 23, attempted: 0 });
    const a = await stageBatch(baseline, replay.rows, 4);
    const b = await stageBatch(packed, replay.rows, 4);
    expect(agreement(a, b).paired).toBe(15);
    expect(count()).toBe(23);
  },
);

test("meters concurrent responses by input, blocks further HTTP requests after rate limiting", async () => {
  const url = "https://openrouter.ai/api/v1/chat/completions";
  let sent = 0;
  const transport = Object.assign(
    async () => {
      sent++;
      return sent === 3 ? new Response(null, { status: 429 }) : Response.json({});
    },
    { preconnect: fetch.preconnect },
  );
  const meter = metered(8, transport);
  const a = planCase(fixture("aa", "A"), "packed", "mock");
  const b = planCase(fixture("bb", "B"), "packed", "mock");
  const live = {
    maxCalls: 8,
    extract: meter.extract({
      async extract(text) {
        await meter.request(url);
        if (text === "A") await Bun.sleep(5);
        meter.onUsage({ inputTokens: text === "A" ? 12 : 15, outputTokens: 3, costUsd: 0.0001 });
        return [];
      },
    }),
  };
  await fill([a, b], cache, 2, live);
  expect(meter.report([a]).inputTokens).toBe(12);
  expect(meter.report([b]).inputTokens).toBe(15);
  expect(meter.report().inputTokens).toBe(27);
  const more = ["c", "d", "e"].map((s) => planCase(fixture(s), "packed", "mock"));
  await fill(more, cache, 1, live);
  expect(sent).toBe(3);
  expect(meter.report()).toMatchObject({ sent: 3, statuses: { "200": 2, "429": 1 }, costUsd: null });
});

test.skipIf(!existsSync("data/mixed-corpus/expanded/documents.jsonl"))(
  "all mixed tiers are lossless, nested and budgeted without answering questions",
  async () => {
    const seen = new Set<string>();
    for (const tier of tiers) {
      const corpus = await loadTier(tier);
      const baseline = corpus.map((c) => planCase(c, "baseline", "mock"));
      const packed = corpus.map((c) => planCase(c, "packed", "mock"));
      expect([summarize(baseline).calls, summarize(packed).calls, summarize(packed, seen).calls]).toEqual(
        {
          smoke: [19, 15, 15],
          core: [71, 54, 39],
          expanded: [124, 93, 39],
        }[tier],
      );
      if (tier === "smoke") expect(summarize([...baseline, ...packed]).calls).toBe(23);
      for (const plan of packed) {
        const { text } = plan.request.source;
        let cursor = 0;
        for (const chunk of plan.chunks) {
          expect(chunk.start).toBeLessThanOrEqual(cursor);
          cursor = chunk.end;
          seen.add(chunk.key);
        }
        expect(cursor).toBe(text.length);
      }
      const update = corpus.find((c) => c.seed)!;
      const changed = structuredClone(update);
      changed.seed!.release.catalog.predicates[0]!.aliases.push("new-alias");
      expect(planCase(update, "packed", "mock").chunks).not.toEqual(
        planCase(changed, "packed", "mock").chunks,
      );
    }
  },
);
