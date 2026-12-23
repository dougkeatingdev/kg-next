import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInference } from "../../src/inference";
import { ChunkCache } from "./cache";
import { loadTier, tiers, type Tier } from "./input";
import { planCase, summarize, type Profile } from "./plan";
import { fill, stageBatch } from "./run";

// Intercept the real Mastra serializer. The provider stub never uses the network,
// never invents facts and only checkpoints into a throwaway benchmark directory.
function offline() {
  let requests = 0,
    bytes = 0;
  const transport = Object.assign(
    async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (typeof init?.body !== "string") throw new Error("Expected a serialized extraction request");
      requests++;
      bytes += Buffer.byteLength(init.body);
      const message = { role: "assistant", content: JSON.stringify({ observations: [] }) };
      const choice = { index: 0, finish_reason: "stop" };
      if (JSON.parse(init.body).stream) {
        const chunk = { choices: [{ ...choice, delta: message }] };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return Response.json({ choices: [{ ...choice, message }] });
    },
    { preconnect: fetch.preconnect },
  );
  const model = "offline/extractor";
  const inference = createInference(
    {
      apiKey: "offline",
      chatModel: model,
      embeddingModel: "unused",
      dimensions: 2,
      timeoutMs: 15_000,
    },
    transport,
    () => {},
  );
  return { model, inference, stats: () => ({ requests, bytes }) };
}

const elapsed = (start: number) => Math.round((performance.now() - start) * 10) / 10;

async function trial(profile: Profile, workers: number, selection: readonly Tier[]) {
  const dir = await mkdtemp(join(tmpdir(), "kg-mixed-run-"));
  const cache = new ChunkCache(dir);
  try {
    const mock = offline();
    const results = [];
    for (const tier of selection) {
      const start = performance.now();
      const plans = (await loadTier(tier)).map((row) => planCase(row, profile, mock.model));
      const before = mock.stats();
      const { rows, stats } = await fill(plans, cache, workers, {
        extract: (job) => mock.inference.extract(job.text, job.predicates),
        maxCalls: 10000,
      });
      const after = mock.stats();
      if (
        stats.failed ||
        stats.saturated ||
        stats.deferred ||
        after.requests - before.requests !== stats.attempted
      )
        throw new Error("Failed local extraction simulation");
      const preparedMs = elapsed(start);
      const staging = performance.now();
      await stageBatch(plans, rows, workers);
      const stageMs = elapsed(staging);
      const replay = performance.now();
      const warm = await fill(plans, cache, workers);
      if (warm.stats.deferred) throw new Error("Missing warm checkpoints");
      results.push({
        tier,
        ...summarize(plans),
        additionalCalls: stats.attempted,
        reused: stats.hits,
        additionalInputUnits: stats.attemptedInputUnits,
        additionalRequestBytes: after.bytes - before.bytes,
        preparedMs,
        stageMs,
        warmReadMs: elapsed(replay),
      });
    }
    return results;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function benchmark(workers: number, repetitions = 3) {
  // Warm up the JS runtime, serializer and embedded engine before paired runs.
  await trial("baseline", 1, ["smoke"]);
  const runs = [];
  for (let i = 0; i < repetitions; i++) {
    const configs = [...new Set([1, workers])].flatMap((count) =>
      (["baseline", "packed"] as const).map((profile) => ({ profile, workers: count })),
    );
    for (const config of i % 2 ? [...configs].reverse() : configs) {
      runs.push({
        ...config,
        repetition: i + 1,
        results: await trial(config.profile, config.workers, tiers),
      });
    }
  }
  return { runtime: Bun.version, provider: "offline, empty responses", runs };
}
