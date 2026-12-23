import { rm } from "node:fs/promises";
import { digest } from "../src/contracts";
import { sourceTag, subjectTag, reconcileRemovals } from "../src/removal";

import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { validateCalibration } from "../src/calibration";
import { Graph, type GraphConfig } from "../src/graph";

const samples = Array.from({ length: 40 }, (_, i) => ({
  id: String(i),
  label: i < 20,
  probability: i < 20 ? 0.9 : 0.1,
}));
const tasks = ["sufficient", "deprecate"].map((task) => ({
  task,
  threshold: 0.8,
  dataset: "held-out",
  samples,
}));
const artifact = { model: "classifier", tasks };
const calibration = validateCalibration(artifact, "classifier");
const scopes = ["public"];
const usage = { inputTokens: 1, outputTokens: 1, costUsd: null };
const validFrom = "2026-01-01";
const source = { id: "new", revision: "1", family: "fixture", text: "Atlas North owner Bob" };
let g: Graph;
afterEach(async () => {
  await g?.close();
});

test("calibration requires independent labeled examples and acceptable per-task metrics", () => {
  expect(calibration.sufficient?.threshold).toBe(0.8);
  expect(() => validateCalibration(artifact, "other")).toThrow();
  for (const change of [
    { dataset: "" },
    { task: "unknown" },
    { threshold: 0.05 },
    { samples: samples.slice(1) },
    { samples: samples.map((s) => ({ ...s, id: "same" })) },
    { samples: samples.map((s) => ({ ...s, probability: NaN })) },
  ]) {
    expect(() =>
      validateCalibration({ ...artifact, tasks: [{ ...tasks[0], ...change }] }, "classifier"),
    ).toThrow();
  }
});

async function setup(score: number, overrides: Partial<GraphConfig> = {}) {
  const calls: string[] = [];
  g = await Graph.open({
    graph: "gates",
    endpoint: "mem://",
    model: "local",
    dimensions: 2,
    allowedScopes: [],
    documentScopes: scopes,
    askScopes: scopes,
    calibration,
    inference: {
      embed: async () => [],
      extract: async (text) => {
        calls.push("extract");
        return [
          {
            subject: "Atlas North",
            predicate: "owner",
            value: { entity: "Bob" },
            start: 0,
            end: text.length,
            quote: text,
            validFrom: null,
            validTo: null,
            negative: false,
          },
        ];
      },
    },
    decisionModel: async (_, __, task = "sufficient") => {
      calls.push(task);
      if (score < 0) throw new Error("provider details");
      return { output: score, usage };
    },
    ...overrides,
  });
  await g.release({
    operation: "schema",
    base: 0,
    catalog: { mode: "fixed", predicates: [{ id: "owner", kind: "entity", cardinality: "one" }] },
  });
  const text = "Atlas North owner Alice";
  await g.publish({
    base: 1,
    operation: "old",
    scope: "public",
    source: { ...source, id: "old", text },
    claims: [
      {
        subject: "Atlas North",
        predicate: "owner",
        value: { entity: "Alice" },
        start: 0,
        end: text.length,
        validFrom,
      },
    ],
  });
  const result = await g.query({ subject: "Atlas North", at: validFrom }, scopes);
  const assertion = result.hits[0]!.segments[0]!.version.id;
  return {
    calls,
    assertion,
    input: { operation: "stage", source, scope: "public", validFrom, deprecate: [assertion] },
  };
}

const ask = { question: "Find Atlas", at: validFrom, decision: "gate" };
for (const score of [0.1, -1, 0.95]) {
  test("gated search preserves exact answers and checks non-exact evidence at score " + score, async () => {
    const { calls } = await setup(score);
    await expect(g.ask(ask, ["private"])).rejects.toMatchObject({ status: 403 });
    const exact = await g.ask({ ...ask, question: "Find Atlas North" }, scopes);
    expect(exact.citations).toHaveLength(1);
    expect(calls).toEqual([]);
    const answer = await g.ask(ask, scopes);
    expect(answer.citations.length).toBe(score >= 0.8 ? 1 : 0);
    expect(calls).toEqual(["sufficient"]);
  });
}

for (const score of [0.9, -1]) {
  test("deprecation flags require named review and persist on retry at score " + score, async () => {
    const { input, calls, assertion } = await setup(score);
    const result = await g.ingestDocument(input, scopes);
    if (result.status !== "review") throw new Error("review was bypassed");
    expect(result.reasons).toContain("deprecation");
    expect(result.draft.deprecation).toMatchObject([{ assertion, review: true }]);
    expect(await g.ingestDocument(input, scopes)).toEqual(result);
    expect(calls).toEqual(["extract", "deprecate"]);
    expect((await g.catalog()).k).toBe(2);
    const command = { base: 2, stage: result.draft.stage, operation: "commit" };
    await expect(g.commitDocument(command, scopes)).rejects.toThrow("named reviewer");
    expect((await g.commitDocument({ ...command, reviewer: "Pat" }, scopes)).k).toBe(3);
  });
}

test("candidate validation, authorization and passage bounds precede extraction", async () => {
  const { input, calls } = await setup(0.1);
  await expect(g.stageDocument(input, ["private"])).rejects.toMatchObject({ status: 403 });
  await expect(g.stageDocument({ ...input, deprecate: [randomUUID()] }, scopes)).rejects.toMatchObject({
    status: 409,
  });
  await expect(
    g.stageDocument({ ...input, source: { ...source, text: "x".repeat(4001) } }, scopes),
  ).rejects.toMatchObject({ status: 413 });
  expect(calls).toEqual([]);
  expect((await g.ingestDocument(input, scopes)).status).toBe("published");
});

test("missing policy blocks both gates without changing default ingestion", async () => {
  const { input, calls } = await setup(0.1, { calibration: undefined });
  await expect(g.stageDocument(input, scopes)).rejects.toMatchObject({ status: 503 });
  await expect(g.ask(ask, scopes)).rejects.toMatchObject({ status: 503 });
  expect(calls).toEqual([]);
  expect((await g.ingestDocument({ ...input, deprecate: undefined }, scopes)).status).toBe("published");
  expect(calls).toEqual(["extract"]);
});
for (const [kind, tag] of [
  ["source", sourceTag(digest(["public", "old", "1"]))],
  ["subject", subjectTag("Alice")],
]) {
  test("removing the prior " + kind + " wipes dependent deprecation drafts", async () => {
    const { input } = await setup(0.95);
    const { stage } = await g.stageDocument(input, scopes);
    const file = "test/.remove-" + randomUUID() + ".json";
    try {
      await Bun.write(file, JSON.stringify({ format: "kg-removal-v1", graph: "gates", tags: [tag] }));
      await reconcileRemovals(g.db, "gates", file);
      await expect(g.document({ stage }, scopes)).rejects.toMatchObject({ status: 404 });
    } finally {
      await rm(file, { force: true });
    }
  });
}

test("document allowance cannot substitute for ask permission", async () => {
  const { input, calls } = await setup(0.9, { askScopes: [] });
  await expect(g.stageDocument(input, scopes)).rejects.toMatchObject({ status: 403 });
  expect(calls).toEqual([]);
});

for (const action of ["assert", "replace"]) {
  test("superseded or disputed assertions never reach providers after " + action, async () => {
    const { input, calls } = await setup(0.9);
    await g.publish({
      operation: "change",
      base: 2,
      scope: "public",
      source: { ...source, id: "change" },
      claims: [
        {
          subject: "Atlas North",
          predicate: "owner",
          value: { entity: "Bob" },
          start: 0,
          end: source.text.length,
          validFrom,
          action,
        },
      ],
    });
    await expect(g.stageDocument(input, scopes)).rejects.toMatchObject({ status: 409 });
    expect(calls).toEqual([]);
  });
}
