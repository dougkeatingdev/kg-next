import { expect, test } from "bun:test";
import type { Workload } from "../scripts/model-eval/corpus";
import { latencyMetrics } from "../scripts/model-eval/metrics";
import { quality } from "../scripts/model-eval/ranking";
import { review } from "../scripts/model-eval/review";

const work: Workload = {
  qa: ["m", "l", "a"].map((scope) => ({
    scope, question: "private", documents: Array(5).fill("private text"),
  })),
  gold: new Map([
    ["m", { dataset: "musique", type: "bridge", relevant: [0, 4], abstain: false }],
    ["l", { dataset: "longmemeval", type: "multi", relevant: [0, 1], abstain: false }],
    ["a", { dataset: "longmemeval", type: "none", relevant: [], abstain: true }],
  ]),
  updates: ["u", "v"].map((id) => ({ id, scope: id, question: "private", passage: "private" })),
  deprecated: new Map([["u", false], ["v", true]]),
};

function fixture(): Parameters<typeof review>[1] {
  const predictions = [
    { scope: "a", order: [0, 1, 2, 3, 4], probability: 0.5 },
    { scope: "l", order: [0, 2, 3, 1, 4], probability: 0.8 },
    { scope: "m", order: [4, 0, 1, 2, 3], probability: 0.49 },
  ];
  const updates = [{ id: "v", probability: 0 }, { id: "u", probability: 0.5 }];
  return {
    complete: true, failedCases: 0, expected: 5, models: ["test"], dimensions: undefined,
    samples: [], breakdown: [], onlineLatency: latencyMetrics([]), billedUsd: null,
    usdPerThousandQueries: null, pairedVsBM25: undefined, predictions, updates,
    quality: quality(work, predictions, updates, true),
  };
}

test("reviews a subset in workload order without source text or evidence labels", () => {
  const trial = fixture();
  trial.predictions.push({ scope: "outside", order: [0], probability: 1 });
  trial.updates.push({ id: "outside", probability: 0 });
  const result = review(work, trial);
  expect(result.quality.completed).toBe(3);
  expect(result.quality.deprecation?.n).toBe(2);
  expect(result.pairedVsBM25.musiqueAll4.delta).toBe(1);
  expect(result.pairedVsBM25.longMemEvalRecall2.delta).toBe(-0.5);
  expect(result.gains).toEqual([{ scope: "m", dataset: "musique", type: "bridge", before: 0, after: 1 }]);
  expect(result.losses).toEqual([{ scope: "l", dataset: "longmemeval", type: "multi", before: 1, after: 0.5 }]);
  expect(result.falseAcceptances).toEqual([{ scope: "l", abstain: false }, { scope: "a", abstain: true }]);
  expect(result.falseRejections).toEqual([{ scope: "m", abstain: false }]);
  expect(result.falseRetirements).toEqual(["u"]);
  expect(result.missedRetirements).toEqual(["v"]);
  expect(JSON.stringify(result)).not.toMatch(/private|outside|relevant|deprecated|documents/);
});

test("retrieval-only trials have no decision errors", () => {
  const trial = fixture();
  trial.predictions.forEach((p) => delete p.probability);
  trial.updates = [];
  trial.quality = quality(work, trial.predictions, [], false);
  const result = review(work, trial);
  expect(result.quality.sufficiency).toBeUndefined();
  expect(result.missedRetirements).toEqual([]);
  expect(result.gains).toHaveLength(1);
});

test("rejects incomplete trials and missing, duplicated or malformed matched rows", () => {
  const trial = fixture();
  const [first, ...rest] = trial.predictions;
  expect(() => review(work, { ...trial, complete: false })).toThrow();
  for (const predictions of [
    rest, [...trial.predictions, first!], [{ ...first!, probability: undefined }, ...rest],
    [{ ...first!, probability: NaN }, ...rest], [{ ...first!, order: [0, 1] }, ...rest],
    [{ ...first!, order: [0, 1, 2, 3, 5] }, ...rest], [{ ...first!, order: [0, 1, 2, 3, 3] }, ...rest],
  ]) expect(() => review(work, { ...trial, predictions })).toThrow();
  for (const updates of [[], [...trial.updates, ...trial.updates], trial.updates.map((u) => ({ ...u, probability: 2 }))])
    expect(() => review(work, { ...trial, updates })).toThrow();
});
