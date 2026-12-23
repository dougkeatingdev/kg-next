import { lexicalScores, normalize } from "../../src/search";
import type { QA, Workload } from "./corpus";
import { decisionMetrics, latencyMetrics, pairedDelta, rankingMetrics } from "./metrics";

export const depth = 3;
export const byScore = (scores: number[]) =>
  scores.map((_, i) => i).sort((a, b) => scores[b]! - scores[a]! || a - b);

export function bm25({ question, documents }: QA) {
  return byScore(lexicalScores(question, documents));
}

export function denseOrder(vectors: number[][], query: number[]) {
  const q = normalize(query);
  return byScore(
    vectors.map((v) => {
      if (v.length !== query.length) throw new Error("Dimension mismatch");
      return normalize(v).reduce((dot, x, i) => dot + x * q[i]!, 0);
    }),
  );
}

export function prefixOrder(vectors: number[][], query: number[], width: number) {
  if (!Number.isSafeInteger(width) || width < 1 || width >= query.length) return undefined;
  const hasPrefix = (v: number[]) => v.some((n, i) => i < width && n !== 0);
  if (!hasPrefix(query) || !vectors.every(hasPrefix)) return undefined;
  return denseOrder(
    vectors.map((v) => v.slice(0, width)),
    query.slice(0, width),
  );
}

export function fusion(lexical: number[], dense: number[]) {
  return byScore(
    lexical.map((_, index) => 1 / (61 + lexical.indexOf(index)) + 1 / (61 + dense.indexOf(index))),
  );
}

export type Prediction = {
  scope: string;
  order: number[];
  dense?: number[];
  prefix?: number[];
  hybrid?: number[];
  probability?: number;
};
export type UpdatePrediction = { id: string; probability: number };

export function pairedRanking(work: Workload, predictions: Prediction[]) {
  const inputs = new Map(work.qa.map((row) => [row.scope, row]));
  const pairs = predictions.flatMap(({ scope, order }) => {
    const gold = work.gold.get(scope)!;
    if (gold.abstain || !gold.relevant.length) return [];
    const evaluate = (rank: number[], k: number) =>
      rankingMetrics([{ order: rank, relevant: gold.relevant }], k);
    const baseline = bm25(inputs.get(scope)!);
    return [
      {
        dataset: gold.dataset,
        recall2: evaluate(order, 2).recall! - evaluate(baseline, 2).recall!,
        all4: evaluate(order, 4).allEvidence! - evaluate(baseline, 4).allEvidence!,
        ndcg4: evaluate(order, 4).ndcg! - evaluate(baseline, 4).ndcg!,
      },
    ];
  });
  return {
    musiqueAll4: pairedDelta(pairs.filter((p) => p.dataset === "musique").map((p) => p.all4)),
    longMemEvalRecall2: pairedDelta(pairs.filter((p) => p.dataset === "longmemeval").map((p) => p.recall2)),
    ndcg4: pairedDelta(pairs.map((p) => p.ndcg4)),
  };
}

export function quality(
  work: Workload,
  predictions: Prediction[],
  updates: UpdatePrediction[],
  decision: boolean,
) {
  const rows = predictions.map((p) => ({ ...p, ...work.gold.get(p.scope)! }));
  function metrics(items: typeof rows, field: "order" | "dense" | "hybrid" = "order") {
    const eligible = items
      .filter((x) => !x.abstain && x[field] !== undefined)
      .map((x) => ({ order: x[field]!, relevant: x.relevant }));
    return {
      at1: rankingMetrics(eligible, 1),
      at2: rankingMetrics(eligible, 2),
      at4: rankingMetrics(eligible, 4),
    };
  }
  const labels = rows
    .filter((x) => x.probability !== undefined)
    .map((x) => ({
      probability: x.probability!,
      positive:
        !x.abstain && x.relevant.length > 0 && x.relevant.every((i) => x.order.slice(0, depth).includes(i)),
    }));
  const abstentions = rows.filter((x) => x.abstain && x.probability !== undefined);
  const byDataset = Object.fromEntries(
    [...new Set(rows.map((r) => r.dataset))].map((name) => [
      name,
      metrics(rows.filter((r) => r.dataset === name)),
    ]),
  );
  return {
    completed: rows.length,
    expected: work.qa.length,
    ranking: metrics(rows),
    byDataset,
    ...(rows.some((r) => r.dense) ? { dense: metrics(rows, "dense"), hybrid: metrics(rows, "hybrid") } : {}),
    ...(decision
      ? {
          sufficiency: decisionMetrics(labels),
          abstentions: {
            n: abstentions.length,
            falseAccepts: abstentions.filter((r) => r.probability! >= 0.5).length,
          },
          deprecation: decisionMetrics(
            updates.map((row) => ({ positive: work.deprecated.get(row.id)!, probability: row.probability })),
          ),
          expectedUpdates: work.updates.length,
        }
      : {}),
  };
}

// No key, model calls, synthetic vectors or gold-dependent candidate generation.
export function baseline(work: Workload) {
  const ms: number[] = [];
  const predictions = work.qa.map((row) => {
    const start = performance.now();
    const order = bm25(row);
    ms.push(performance.now() - start);
    return { scope: row.scope, order, probability: 1 };
  });
  const unchanged = work.updates.map(({ id }) => ({ id, probability: 0 }));
  return {
    name: "BM25 / always sufficient / never deprecate",
    latency: latencyMetrics(ms),
    costUsd: 0,
    quality: quality(work, predictions, unchanged, true),
  };
}
