import type { AskUsage } from "../../src/ask-contracts";
import { createDecision } from "../../src/decision";
import { createEmbedder } from "../../src/embed-model";
import { createReranker } from "../../src/reranker";
import type { Workload, QA, Update } from "./corpus";
import { latencyMetrics } from "./metrics";
import { forecast, type Variant, type Model } from "./plan";
import {
  bm25,
  denseOrder,
  depth,
  fusion,
  pairedRanking,
  prefixOrder,
  quality,
  type Prediction,
  type UpdatePrediction,
} from "./ranking";

type Phase = "index" | "query" | "rerank" | "sufficient" | "deprecate";
type Sample = {
  phase: Phase;
  id: string;
  iteration: number;
  ms: number;
  usage?: AskUsage;
  status: number | null;
  ok: boolean;
};
export type Progress = {
  index: number;
  kind: "qa" | "update";
  sent: number;
  halted: boolean;
  results: ReturnType<ReturnType<typeof trial>["delta"]>[];
};
type Settings = {
  apiKey: string;
  timeoutMs: number;
  evidenceTimeoutMs?: number;
  dimensions?: number;
  prefixDimensions?: number;
  maxCalls: number;
  repeat: number;
  onProgress?: (progress: Progress) => Promise<void>;
};

function cost(samples: Sample[], model: Model) {
  const known = samples.filter((x) => x.usage?.costUsd != null);
  const total = (key: keyof AskUsage) =>
    samples.some((x) => x.usage?.[key] == null) ? null : samples.reduce((n, x) => n + x.usage![key]!, 0);
  const tokens = total("inputTokens");
  return {
    calls: samples.length,
    failed: samples.filter((s) => !s.ok).length,
    reportedCosts: known.length,
    inputTokens: tokens,
    outputTokens: total("outputTokens"),
    billedUsd: total("costUsd"),
    reportedSubtotalUsd: known.reduce((n, x) => n + x.usage!.costUsd!, 0),
    inputAtCatalogRateUsd:
      tokens === null || model.usdPerMillionInput === null ? null : (tokens * model.usdPerMillionInput) / 1e6,
    latency: latencyMetrics(samples.filter((s) => s.ok).map((s) => s.ms)),
  };
}

const urls = new Set(["embeddings", "decisions", "rerank"].map((x) => "https://openrouter.ai/api/v1/" + x));

// One evaluation owns a single, serial transport. Bound requests even if an SDK retries.
function budget(limit: number, fetcher: typeof fetch) {
  let sent = 0,
    halted = false;
  let active: Sample | undefined;
  const request = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (
        !active ||
        active.status !== null ||
        halted ||
        sent >= limit ||
        !urls.has(url) ||
        init?.method !== "POST"
      )
        throw new Error("Blocked evaluation request");
      sent++;
      active.status = 0;
      try {
        const res = await fetcher(input, { ...init, redirect: "error" });
        active.status = res.status;
        if ([401, 402, 403, 429].includes(res.status)) halted = true;
        return res;
      } catch {
        if (!init.signal?.aborted) halted = true;
        throw new Error("Evaluation transport failed");
      }
    },
    { preconnect: fetcher.preconnect },
  );
  return {
    request,
    stats: () => ({ sent, halted }),
    begin: (s: Sample) => {
      active = s;
    },
    end: () => {
      active = undefined;
    },
  };
}

function trial(variant: Variant, settings: Settings, transport: ReturnType<typeof budget>) {
  const samples: Sample[] = [],
    predictions: Prediction[] = [],
    updates: UpdatePrediction[] = [];
  const onlineMs: number[] = [];
  const configure = (model: Model, timeoutMs: number, dimensions?: number) => ({
    apiKey: settings.apiKey,
    model: model.id,
    timeoutMs,
    ...(dimensions !== undefined ? { dimensions } : {}),
  });
  const evidenceTimeout = settings.evidenceTimeoutMs ?? settings.timeoutMs;
  const embed =
    variant.embedding &&
    createEmbedder(configure(variant.embedding, settings.timeoutMs, settings.dimensions), transport.request);
  const rerank = variant.rerank && createReranker(configure(variant.rerank, evidenceTimeout), transport.request);
  const decide = variant.decision && createDecision(configure(variant.decision, evidenceTimeout), transport.request);
  let dimensions: number | undefined,
    failedCases = 0;

  async function call<T>(
    phase: Phase,
    id: string,
    iteration: number,
    fn: () => Promise<{ output: T; usage: AskUsage }>,
  ) {
    const sample: Sample = { phase, id, iteration, ms: 0, status: null, ok: false };
    samples.push(sample);
    transport.begin(sample);
    const start = performance.now();
    try {
      const r = await fn();
      sample.usage = r.usage;
      sample.ok = true;
      return r.output;
    } finally {
      sample.ms = performance.now() - start;
      transport.end();
    }
  }
  // Keep document vectors for this scope across repeated queries. No query
  // embedding, evidence decision or ranking is cached across latency samples.
  async function qa(row: QA) {
    const { scope, documents, question } = row;
    let vectors: number[][] | undefined;
    if (embed) {
      try {
        vectors = await call("index", scope, 0, () => embed(documents, "context"));
        dimensions ??= vectors[0]!.length;
        if (vectors.some((v) => v.length !== dimensions)) throw new Error("Dimension changed");
      } catch {
        failedCases++;
        return;
      }
    }
    for (let i = 0; i < settings.repeat && !transport.stats().halted; i++) {
      try {
        const start = performance.now();
        const p: Prediction = { scope, order: bm25(row) };
        if (embed && vectors) {
          const [q] = await call("query", scope, i, () => embed([question], "query"));
          p.dense = denseOrder(vectors, q!);
          if (settings.prefixDimensions && settings.prefixDimensions < q!.length) {
            const prefix = prefixOrder(vectors, q!, settings.prefixDimensions);
            if (prefix) p.prefix = prefix;
          }
          p.hybrid = fusion(p.order, p.dense);
          p.order = p.hybrid;
        }
        if (rerank) {
          const candidates = p.order.map((index) => documents[index]!);
          const indices = await call("rerank", scope, i, () => rerank(question, candidates));
          p.order = indices.map((index) => p.order[index]!);
        }
        if (decide) {
          const evidence = p.order.slice(0, depth).map((index) => documents[index]!);
          p.probability = await call("sufficient", scope, i, () => decide(question, evidence));
        }
        onlineMs.push(performance.now() - start);
        if (i === 0) predictions.push(p);
      } catch {
        failedCases++;
      }
    }
  }
  async function update(row: Update) {
    if (!decide) return;
    for (let i = 0; i < settings.repeat && !transport.stats().halted; i++) {
      try {
        const probability = await call("deprecate", row.id, i, () =>
          decide(row.question, [row.passage], "deprecate"),
        );
        if (i === 0) updates.push({ id: row.id, probability });
      } catch {
        failedCases++;
      }
    }
  }
  function report(work: Workload) {
    const phases = {
      index: variant.embedding,
      query: variant.embedding,
      rerank: variant.rerank,
      sufficient: variant.decision,
      deprecate: variant.decision,
    };
    const breakdown = Object.entries(phases).flatMap(([phase, model]) =>
      model
        ? [
            {
              phase,
              model: model.id,
              ...cost(
                samples.filter((s) => s.phase === phase),
                model,
              ),
            },
          ]
        : [],
    );
    const expected = forecast([variant], work, settings.repeat).calls;
    const complete =
      failedCases === 0 &&
      samples.length === expected &&
      predictions.length === work.qa.length &&
      (!decide || updates.length === work.updates.length);
    const queryStages = breakdown.filter((s) => s.phase !== "index" && s.phase !== "deprecate");
    const usdPerThousandQueries =
      !complete || !onlineMs.length || queryStages.some((s) => s.billedUsd === null)
        ? null
        : (1000 * queryStages.reduce((n, s) => n + s.billedUsd!, 0)) / onlineMs.length;
    return {
      models: Object.values(variant).map((m) => m.id),
      complete,
      expected,
      dimensions,
      failedCases,
      billedUsd:
        !complete || breakdown.some((s) => s.billedUsd === null)
          ? null
          : breakdown.reduce((n, s) => n + s.billedUsd!, 0),
      onlineLatency: latencyMetrics(onlineMs),
      usdPerThousandQueries,
      pairedVsBM25: complete && (embed || rerank) ? pairedRanking(work, predictions) : undefined,
      breakdown,
      quality: quality(work, predictions, updates, !!decide),
      predictions,
      updates,
      samples,
    };
  }
  let offsets = { samples: 0, predictions: 0, updates: 0, onlineMs: 0 };
  function delta() {
    const result = {
      models: Object.values(variant).map((m) => m.id),
      dimensions,
      failedCases,
      samples: samples.slice(offsets.samples),
      predictions: predictions.slice(offsets.predictions),
      updates: updates.slice(offsets.updates),
      onlineMs: onlineMs.slice(offsets.onlineMs),
    };
    offsets = {
      samples: samples.length,
      predictions: predictions.length,
      updates: updates.length,
      onlineMs: onlineMs.length,
    };
    return result;
  }
  return { qa, update, report, delta };
}

export async function evaluate(
  work: Workload,
  variants: Variant[],
  settings: Settings,
  fetcher: typeof fetch = fetch,
) {
  if (
    !settings.apiKey.trim() ||
    !Number.isInteger(settings.repeat) ||
    settings.repeat < 1 ||
    !Number.isSafeInteger(settings.maxCalls) ||
    forecast(variants, work, settings.repeat).calls > settings.maxCalls
  )
    throw new Error("Missing credentials or inadequate evaluation budget");
  const transport = budget(settings.maxCalls, fetcher);
  const trials = variants.map((v) => trial(v, settings, transport));
  let journalMs = 0;
  const start = performance.now();
  // Rotate the starting model across cases to spread cold starts and provider drift.
  for (const [index, row] of [...work.qa, ...work.updates].entries()) {
    for (let i = 0; i < trials.length && !transport.stats().halted; i++) {
      const run = trials[(i + index) % trials.length]!;
      if ("passage" in row) await run.update(row);
      else await run.qa(row);
    }
    if (settings.onProgress) {
      const before = performance.now();
      await settings.onProgress({
        index,
        kind: "passage" in row ? "update" : "qa",
        ...transport.stats(),
        results: trials.map((t) => t.delta()),
      });
      journalMs += performance.now() - before;
    }
    if (transport.stats().halted) break;
  }
  const elapsedMs = performance.now() - start - journalMs;
  return { ...transport.stats(), elapsedMs, results: trials.map((t) => t.report(work)) };
}
