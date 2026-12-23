import { expect, test } from "bun:test";
import { decisionMetrics, latencyMetrics, pairedDelta, rankingMetrics } from "../scripts/model-eval/metrics";

test("paired bootstrap is reproducible and omits single-case intervals", () => {
  expect(pairedDelta([])).toEqual({ n: 0, delta: null, interval95: null });
  expect(pairedDelta([0.5])).toEqual({ n: 1, delta: 0.5, interval95: null });
  expect(pairedDelta([1, 1, 1])).toEqual({ n: 3, delta: 1, interval95: [1, 1] });
  expect(pairedDelta([-1, 0, 0, 1])).toEqual(pairedDelta([-1, 0, 0, 1]));
});

test("ranking averages labeled queries at k and discounts late hits", () => {
  const result = rankingMetrics(
    [
      { order: [0, 1, 2], relevant: [1, 2] },
      { order: [3], relevant: [3] },
      { order: [], relevant: [4] },
      { order: [5], relevant: [] },
    ],
    2,
  );
  const second = 1 / Math.log2(3);
  expect(result.recall).toBe(0.5);
  expect(result.allEvidence).toBe(1 / 3);
  expect(result.mrr).toBe(0.5);
  expect(result.ndcg).toBeCloseTo((1 + second / (1 + second)) / 3);
  expect(result.n).toBe(3);
  expect(rankingMetrics([{ order: [], relevant: [] }], 1)).toEqual({
    n: 0,
    recall: null,
    allEvidence: null,
    mrr: null,
    ndcg: null,
  });
});

test("decision thresholds and confidence boundaries are inclusive", () => {
  const result = decisionMetrics(
    [
      { probability: 0.2, positive: true },
      { probability: 0.8, positive: true },
      { probability: 0.6, positive: false },
      { probability: 0.55, positive: false },
      { probability: 1, positive: true },
    ],
    0.6,
  );
  expect(result.n).toBe(5);
  expect(result.positives).toBe(3);
  expect(result.accuracy).toBe(0.6);
  expect(result.precision).toBe(2 / 3);
  expect(result.recall).toBe(2 / 3);
  expect(result.falsePositiveRate).toBe(0.5);
  expect(result.coverage).toBe(0.6);
  expect(result.selectiveAccuracy).toBe(2 / 3);
  expect(result.brier).toBeCloseTo((0.64 + 0.04 + 0.36 + 0.3025) / 5);
});

test("calibration aggregates signed errors within bins and includes 1", () => {
  const result = decisionMetrics([
    { probability: 0.5, positive: true },
    { probability: 0.59, positive: false },
    { probability: 0.6, positive: true },
    { probability: 1, positive: false },
  ]);
  expect(result.ece).toBeCloseTo((0.09 + 0.4 + 1) / 4);
  expect(result.recall).toBe(1);
});

test("undefined rates are null", () => {
  expect(decisionMetrics([])).toEqual({
    n: 0,
    positives: 0,
    accuracy: null,
    precision: null,
    recall: null,
    falsePositiveRate: null,
    brier: null,
    ece: null,
    coverage: null,
    selectiveAccuracy: null,
  });
  expect(decisionMetrics([{ probability: 0.4, positive: false }])).toMatchObject({
    precision: null,
    recall: null,
    falsePositiveRate: 0,
    coverage: 0,
    selectiveAccuracy: null,
  });
});

test("latencies use nearest ranks without mutating inputs", () => {
  const ms = Array.from({ length: 100 }, (_, i) => 100 - i);
  expect(latencyMetrics(ms)).toEqual({ n: 100, p50Ms: 50, p95Ms: 95, p99Ms: 99 });
  expect(ms[0]).toBe(100);
  expect(latencyMetrics([])).toEqual({ n: 0, p50Ms: null, p95Ms: null, p99Ms: null });
});

test("invalid observations and parameters are rejected", () => {
  for (const value of [-1, NaN, Infinity]) {
    expect(() => latencyMetrics([value])).toThrow();
    expect(() => decisionMetrics([{ probability: value, positive: true }])).toThrow();
    expect(() => rankingMetrics([{ order: [value], relevant: [1] }], 1)).toThrow();
  }
  expect(() => decisionMetrics([], 1.01)).toThrow();
  expect(() => rankingMetrics([], 0)).toThrow();
  expect(() => rankingMetrics([], 1.5)).toThrow();
  expect(() => rankingMetrics([{ order: [1, 1], relevant: [1] }], 2)).toThrow();
});
