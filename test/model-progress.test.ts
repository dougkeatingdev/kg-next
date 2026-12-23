import { expect, test } from "bun:test";
import { readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { options, progressJournal } from "../scripts/evaluate-models";
import type { Workload } from "../scripts/model-eval/corpus";
import { forecast, selection } from "../scripts/model-eval/plan";
import { evaluate, type Progress } from "../scripts/model-eval/run";

const work: Workload = {
  qa: [{ scope: "q", question: "private question", documents: ["private evidence", "other"] }],
  updates: [{ scope: "u", id: "u1", question: "private claim", passage: "private update" }],
  gold: new Map([["q", { dataset: "private gold", type: "test", abstain: false, relevant: [0] }]]),
  deprecated: new Map([["u1", true]]),
};
const models = "openai/text-embedding-3-small,typesafe/jev-1.16";
const settings = {
  ...options(["--tier", "smoke", "--live", "--max-calls", "4", "--models", models]),
  apiKey: "private credential",
};
const variants = await selection(models);
const plan = forecast(variants, work);
const fetcher = Object.assign(
  async (_: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (body.input)
      return Response.json({
        data: body.input.map((_: string, index: number) => ({ index, embedding: [0.1234567, 1] })),
      });
    if (body.questions.deprecate) return new Response("private error", { status: 429 });
    return Response.json({ answers: { sufficient: { type: "noul", noul: 0.8 } }, raw: "private body" });
  },
  { preconnect: fetch.preconnect },
);

test("journal contains only new case data, with cumulative transport and failure counts", async () => {
  const path = join(tmpdir(), crypto.randomUUID() + ".progress.ndjson");
  const onProgress = await progressJournal(path, settings, plan, "digest");
  try {
    await evaluate(work, variants, { ...settings, onProgress }, fetcher);
    const raw = await readFile(path, "utf8");
    expect(raw).not.toMatch(/private|0\.1234567|relevant/);
    const lines = raw.trimEnd().split("\n");
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]!)).toMatchObject({ kind: "header", inputs: "digest", plan });
    const qa: Progress = JSON.parse(lines[1]!);
    expect(qa).toMatchObject({ kind: "qa", index: 0, sent: 3, halted: false });
    expect(qa.results[0]!.dimensions).toBe(2);
    expect(qa.results[0]!.samples).toHaveLength(2);
    expect(qa.results[1]!.predictions[0]!.probability).toBe(0.8);
    const update: Progress = JSON.parse(lines[2]!);
    expect(update).toMatchObject({ kind: "update", index: 1, sent: 4, halted: true });
    expect(update.results[0]!.samples).toEqual([]);
    expect(update.results[1]!).toMatchObject({ predictions: [], onlineMs: [], failedCases: 1 });
    expect(update.results[1]!.samples).toHaveLength(1);
  } finally {
    await unlink(path);
  }
});

test("journal failure stops requests before the next case", async () => {
  let calls = 0;
  const request = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      calls++;
      return fetcher(url, init);
    },
    { preconnect: fetch.preconnect },
  );
  const onProgress = async () => {
    throw new Error("disk full");
  };
  await expect(evaluate(work, variants, { ...settings, onProgress }, request)).rejects.toThrow("disk full");
  expect(calls).toBe(3);
});
