function rate(total: number, n: number) {
  return n ? total / n : null;
}

function validateIds(ids: number[]) {
  for (const id of ids) {
    if (!Number.isSafeInteger(id) || id < 0) throw new RangeError("Expected a nonnegative integer ID");
  }
  if (new Set(ids).size !== ids.length) throw new RangeError("Duplicate ID in ranking or evidence");
}

export function rankingMetrics(rows: { order: number[]; relevant: number[] }[], k: number) {
  if (!Number.isSafeInteger(k) || k < 1) throw new RangeError("Expected a positive integer k");
  let n = 0,
    recall = 0,
    allEvidence = 0,
    mrr = 0,
    ndcg = 0;
  for (const { order, relevant } of rows) {
    validateIds(order);
    validateIds(relevant);
    if (!relevant.length) continue;
    n++;
    const evidence = new Set(relevant);
    let hits = 0,
      dcg = 0,
      ideal = 0;
    for (let i = 0; i < Math.min(k, Math.max(order.length, evidence.size)); i++) {
      const discount = 1 / Math.log2(i + 2);
      if (i < evidence.size) ideal += discount;
      if (i < order.length && evidence.has(order[i]!)) {
        if (!hits) mrr += 1 / (i + 1);
        hits++;
        dcg += discount;
      }
    }
    recall += hits / evidence.size;
    if (hits === evidence.size) allEvidence++;
    ndcg += dcg / ideal;
  }
  return {
    n,
    recall: rate(recall, n),
    allEvidence: rate(allEvidence, n),
    mrr: rate(mrr, n),
    ndcg: rate(ndcg, n),
  };
}

function validateProbability(value: number) {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError("Expected a value in [0, 1]");
}

export function decisionMetrics(rows: { probability: number; positive: boolean }[], threshold = 0.5) {
  validateProbability(threshold);
  const n = rows.length;
  const residuals = Array<number>(10).fill(0);
  let positives = 0,
    tp = 0,
    fp = 0,
    correct = 0,
    accepted = 0,
    acceptedCorrect = 0,
    brier = 0;
  for (const { probability, positive } of rows) {
    validateProbability(probability);
    if (typeof positive !== "boolean") throw new TypeError("Expected a boolean label");
    const predicted = probability >= threshold;
    if (positive) positives++;
    if (predicted && positive) tp++;
    if (predicted && !positive) fp++;
    if (predicted === positive) correct++;
    if (probability >= 0.8 || probability <= 0.2) {
      accepted++;
      if (predicted === positive) acceptedCorrect++;
    }
    const error = probability - Number(positive);
    brier += error ** 2;
    const bin = Math.min(9, Math.floor(probability * 10));
    residuals[bin] = residuals[bin]! + error;
  }
  // Each bin's summed residual already weights its calibration gap by its size.
  const gap = residuals.reduce((sum, residual) => sum + Math.abs(residual), 0);
  return {
    n,
    positives,
    accuracy: rate(correct, n),
    precision: rate(tp, tp + fp),
    recall: rate(tp, positives),
    falsePositiveRate: rate(fp, n - positives),
    brier: rate(brier, n),
    ece: rate(gap, n),
    coverage: rate(accepted, n),
    selectiveAccuracy: rate(acceptedCorrect, accepted),
  };
}

export function latencyMetrics(ms: number[]) {
  for (const value of ms) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError("Expected finite nonnegative latency");
  }
  const sorted = [...ms].sort((a, b) => a - b);
  const n = sorted.length;
  const rank = (percent: number) => sorted[Math.ceil((percent * n) / 100) - 1] ?? null;
  return { n, p50Ms: rank(50), p95Ms: rank(95), p99Ms: rank(99) };
}

// Resample paired case differences, never individual hops or latency repeats.
export function pairedDelta(deltas: number[]) {
  const n = deltas.length;
  if (!n) return { n, delta: null, interval95: null };
  const mean = deltas.reduce((sum, d) => sum + d, 0) / n;
  if (n < 2) return { n, delta: mean, interval95: null };
  let state = 20261223;
  const means = Array.from({ length: 2000 }, () => {
    let total = 0;
    for (let i = 0; i < n; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      total += deltas[Math.floor((state / 4294967296) * n)]!;
    }
    return total / n;
  }).sort((a, b) => a - b);
  return { n, delta: mean, interval95: [means[49]!, means[1949]!] };
}
