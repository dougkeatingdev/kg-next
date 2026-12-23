import { expect, test } from "bun:test";
import { options } from "../scripts/evaluate-models";
import type { Workload } from "../scripts/model-eval/corpus";
import { forecast, selection } from "../scripts/model-eval/plan";
import { baseline } from "../scripts/model-eval/ranking";
import { evaluate } from "../scripts/model-eval/run";
import { summaryMarkdown, type LiveReport } from "../scripts/model-eval/summary";
import { summarizeFiles, verifiedSummary } from "../scripts/summarize-models";
import { digest } from "../src/contracts";

function workload(): Workload {
  const scopes = ["private1", "private2", "private3", "private4"];
  return {
    qa: scopes.map(scope => ({ scope, question: "hidden", documents: ["hidden"] })),
    gold: new Map(scopes.map((scope, i) => [scope, {
      dataset: i < 2 ? "musique" : "longmemeval", type: "example", abstain: i === 3, relevant: [0],
    }])),
    updates: [{ scope: "private5", id: "private6", question: "hidden", passage: "hidden" }],
    deprecated: new Map([["private6", true]]),
  };
}

async function fixture(): Promise<LiveReport> {
  const work = workload();
  const models = "openai/text-embedding-3-small,typesafe/jev-1.16,mongodb/rerank-3";
  const variants = await selection(models);
  const args = options(["--live", "--tier", "smoke", "--max-calls", "20", "--models", models]);
  const fetcher = Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => {
    const usage = { input_tokens: 10, cost: 0.00001 };
    if (String(url).endsWith("/embeddings"))
      return Response.json({ data: [{ index: 0, embedding: [1, 0] }], usage });
    if (String(url).endsWith("/decisions")) {
      const key = Object.keys(JSON.parse(String(init?.body)).questions)[0]!;
      const noul = key === "deprecate" ? 0.1 : 0.9;
      return Response.json({ answers: { [key]: { type: "noul", noul } }, usage });
    }
    return new Response("hidden payload", { status: 503 });
  }, { preconnect: fetch.preconnect });
  const run = await evaluate(work, variants, { ...args, apiKey: "secret" }, fetcher);
  return { mode: "live", runtime: Bun.version, args, inputs: digest([work.qa, work.updates]), plan: forecast(variants, work),
    local: baseline(work), ...run };
}

test("offline verification matches the workload and compares dense and fused ranks", async () => {
  const input: LiveReport = JSON.parse(JSON.stringify(await fixture()));
  const render = () => verifiedSummary(input, "smoke.json", async () => workload());
  const md = await render();
  expect(md).toStartWith("# smoke.json");
  expect(md).not.toContain("Strict subset");
  expect(md).toContain("(dense only) | 2 | 1.000 | 0.000 [0.000, 0.000]");
  expect(md).toContain("(fused, final)");
  input.results[0]!.predictions[0]!.dense = [9];
  await expect(render()).rejects.toThrow();
  input.results[0]!.predictions[0]!.dense = [0];
  input.inputs = "wrong";
  await expect(render()).rejects.toThrow();
});

test("expanded new appends strict quality from the matching subset without extra accounting", async () => {
  const input = await fixture();
  input.args.tier = "expanded";
  input.args.split = "new";
  const md = await verifiedSummary(input, "expanded.json", async (_, split) => {
    const work = workload();
    if (split === "strict") work.qa.shift();
    return work;
  });
  const appendix = md.split("## Strict subset quality")[1]!;
  expect(appendix).toContain("(dense only) | 1 | 1.000 | 0.000 [—]");
  expect(appendix).toContain("(fused, final) | 1 | 1.000 | 0.000 [—]");
  expect(appendix).toContain("typesafe/jev-1.16 | 3 | 2");
  expect(appendix).toContain("Never deprecate | 1 | 1");
  expect(appendix).not.toMatch(/mongodb|Successful latency|Cost in USD/);
});

test("rejects non-reports and files outside the report directory", async () => {
  await expect(verifiedSummary({}, "invalid")).rejects.toThrow();
  await expect(summarizeFiles([])).rejects.toThrow();
  await expect(summarizeFiles(["data/model-evaluation/../../package.json"])).rejects.toThrow();
});

test("compares matched retrieval and decision results without leaking failures or case IDs", async () => {
  const md = summaryMarkdown(await fixture(), "Smoke");
  expect(md).toContain("Complete | 2 | 8/8");
  expect(md).toContain("Incomplete | — | 4/4 | 4 | rerank HTTP 503 × 4");
  expect(md).toContain("2 | 1.000 | 0.000 [0.000, 0.000] | 1 | 1.000 | 0.000 [—]");
  expect(md).toContain("BM25 + always sufficient | 4 | 3 | 0.250 | 0.250 | 0.750 | 1 | 0 | 1/1");
  expect(md).toContain("Never deprecate | 1 | 1 | 1.000 | 1.000 | 0.000 | 0 | 1");
  expect(md).toContain("typesafe/jev-1.16 | 4 | 3");
  expect(md).toContain("typesafe/jev-1.16 | 1 | 1");
  expect(md).toContain("8/8 | 0.00008 | 0.00008");
  expect(md.split("## Retrieval")[1]!.split("## Successful")[0]).not.toContain("mongodb");
  expect(md).not.toMatch(/secret|private|hidden|undefined|null/);
});

test("probes retain timing and partial cost coverage but exclude quality", async () => {
  const report = await fixture();
  report.args.probe = true;
  const trial = report.results[0]!;
  trial.billedUsd = null;
  trial.breakdown[0]!.reportedCosts = 0;
  trial.breakdown[0]!.reportedSubtotalUsd = 0;
  trial.breakdown[0]!.billedUsd = null;
  const md = summaryMarkdown(report, "Probe");
  expect(md).toContain("Compatibility probe");
  expect(md).toContain("4/8 | 0.00004 | unknown");
  expect(md).toContain("Online QA | index | query");
  expect(md).not.toMatch(/Retrieval|Brier|nDCG/);
});
