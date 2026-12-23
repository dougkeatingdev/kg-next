import assert from "node:assert/strict";
import { readFile, realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { z } from "zod";
import { digest } from "../src/contracts";
import { loadWorkload, type Workload } from "./model-eval/corpus";
import { forecast, selection } from "./model-eval/plan";
import { baseline, bm25, fusion, pairedRanking, quality } from "./model-eval/ranking";
import { review } from "./model-eval/review";
import { type LiveReport, qualitySections, summaryMarkdown } from "./model-eval/summary";
import { tiers } from "./preprocessing/input";

const count = z.int().nonnegative();
const amount = z.number().nonnegative();
const latency = z.object({ n: count, p50Ms: amount.nullable(), p95Ms: amount.nullable(), p99Ms: amount.nullable() });
const order = z.array(count);
const probability = z.number().min(0).max(1);
const phase = z.enum(["index", "query", "rerank", "sufficient", "deprecate"]);
const schema = z.object({
  mode: z.literal("live"), runtime: z.string(), inputs: z.string(),
  sent: count, halted: z.boolean(), elapsedMs: amount,
  args: z.object({
    live: z.literal(true), tier: z.enum(tiers), split: z.enum(["all", "new", "strict"]),
    probe: z.boolean(), pipeline: z.boolean(), models: z.string().trim().min(1).optional(),
    timeoutMs: z.int().min(100).max(120000),
    repeat: z.int().min(1).max(100), maxCalls: z.int().positive().max(100000),
  }),
  local: z.object({ latency }),
  results: z.array(z.object({
    complete: z.boolean(), failedCases: count, dimensions: z.int().positive().optional(),
    onlineLatency: latency, billedUsd: amount.nullable(), usdPerThousandQueries: amount.nullable(),
    samples: z.array(z.object({
      phase, ok: z.boolean(), status: count.max(599).nullable(),
      usage: z.object({ costUsd: amount.nullable() }).optional(),
    })),
    breakdown: z.array(z.object({
      phase, calls: count, reportedCosts: count, reportedSubtotalUsd: amount,
      inputAtCatalogRateUsd: amount.nullable(), latency,
    })),
    predictions: z.array(z.object({
      scope: z.string(), order, dense: order.optional(), hybrid: order.optional(), probability: probability.optional(),
    })),
    updates: z.array(z.object({ id: z.string(), probability })),
  })),
});

export async function verifiedSummary(input: unknown, title: string, load = loadWorkload) {
  const { args } = schema.parse(input);
  const work: Workload = await load(args.tier, args.split);
  if (args.probe) {
    work.qa = work.qa.slice(0, 1);
    work.updates = work.updates.slice(0, 1);
  }
  const report = input as LiveReport;
  assert.equal(report.inputs, digest([work.qa, work.updates]));
  const variants = await selection(args.models, args.pipeline);
  const plan = forecast(variants, work, args.repeat);
  assert.deepEqual(report.plan, plan);
  assert(plan.calls <= args.maxCalls);
  assert.deepEqual(report.local.quality, baseline(work).quality);
  assert.equal(report.results.length, variants.length);
  let sent = 0;
  for (const [i, r] of report.results.entries()) {
    const variant = variants[i]!;
    assert.deepEqual(r.models, Object.values(variant).map(m => m.id));
    assert.equal(r.expected, forecast([variant], work, args.repeat).calls);
    assert(r.samples.length <= r.expected);
    sent += r.samples.filter(s => s.status !== null).length;
    const phases = [...(variant.embedding ? ["index", "query"] : []), ...(variant.rerank ? ["rerank"] : []),
      ...(variant.decision ? ["sufficient", "deprecate"] : [])];
    assert.deepEqual(r.breakdown.map(s => s.phase), phases);
    assert(r.samples.every(s => phases.includes(s.phase)));
    for (const s of r.breakdown) {
      const samples = r.samples.filter(x => x.phase === s.phase);
      assert.equal(s.calls, samples.length);
      assert.equal(s.latency.n, samples.filter(x => x.ok).length);
      assert.equal(s.reportedCosts, samples.filter(x => x.usage?.costUsd != null).length);
      assert.equal(s.reportedSubtotalUsd, samples.reduce((sum, x) => sum + (x.usage?.costUsd ?? 0), 0));
      assert.equal(s.billedUsd, s.reportedCosts === s.calls ? s.reportedSubtotalUsd : null);
    }
    const complete = r.failedCases === 0 && r.samples.length === r.expected &&
      r.predictions.length === work.qa.length && (!variant.decision || r.updates.length === work.updates.length);
    assert.equal(r.complete, complete);
    const total = (stages: typeof r.breakdown) => !complete || stages.some(s => s.billedUsd == null)
      ? null : stages.reduce((sum, s) => sum + s.billedUsd!, 0);
    assert.equal(r.billedUsd, total(r.breakdown));
    const online = total(r.breakdown.filter(s => s.phase !== "index" && s.phase !== "deprecate"));
    assert.equal(r.usdPerThousandQueries, online == null || !r.onlineLatency.n ? null : 1000 * online / r.onlineLatency.n);
    if (!complete || args.probe) continue;
    assert(r.samples.every(s => s.ok));
    assert.equal(r.onlineLatency.n, work.qa.length * args.repeat);
    assert.equal(!!r.dimensions, !!variant.embedding);
    assert.deepEqual(r.updates.map(u => u.id), variant.decision ? work.updates.map(u => u.id) : []);
    for (const [j, p] of r.predictions.entries()) {
      const row = work.qa[j]!;
      assert.equal(p.scope, row.scope);
      assert.equal(p.probability !== undefined, !!variant.decision);
      const indices = row.documents.map((_, k) => k);
      assert.deepEqual(p.order.toSorted((a, b) => a - b), indices);
      if (variant.embedding) {
        assert.deepEqual(p.dense?.toSorted((a, b) => a - b), indices);
        assert.deepEqual(p.hybrid, fusion(bm25(row), p.dense!));
      }
      if (!variant.rerank) assert.deepEqual(p.order, p.hybrid ?? bm25(row));
    }
    assert.deepEqual(r.quality, quality(work, r.predictions, r.updates, !!variant.decision));
    const paired = variant.embedding || variant.rerank ? pairedRanking(work, r.predictions) : undefined;
    assert.deepEqual(r.pairedVsBM25, paired);
  }
  assert.equal(report.sent, sent);
  const summary = summaryMarkdown(report, title, work);
  if (args.tier !== "expanded" || args.split !== "new" || args.probe) return summary;

  const strict = await load("expanded", "strict");
  const scopes = new Set(strict.qa.map(q => q.scope));
  assert.deepEqual(work.qa.filter(q => scopes.has(q.scope)), strict.qa);
  assert.deepEqual(work.updates, strict.updates);
  const trials = report.results.filter(r => r.complete).map(r => {
    const { quality, pairedVsBM25 } = review(strict, r);
    return {
      ...r, quality,
      pairedVsBM25: r.pairedVsBM25 ? pairedVsBM25 : undefined,
      predictions: r.predictions.filter(p => scopes.has(p.scope)),
    };
  });
  const appendix = [
    "## Strict subset quality",
    `Reused predictions for ${strict.qa.length} questions and ${strict.updates.length} prior claims. Timing and costs above cover the full run.`,
    ...qualitySections(trials, baseline(strict).quality, strict, "###"),
  ];
  return summary + "\n" + appendix.join("\n\n") + "\n";
}

export async function summarizeFiles(files: string[]) {
  assert(files.length);
  const root = resolve("data/model-evaluation");
  const reports = [];
  for (const path of files) {
    const title = basename(path);
    assert(/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/.test(title) && dirname(resolve(path)) === root);
    assert.equal(await realpath(path), resolve(path));
    reports.push(await verifiedSummary(JSON.parse(await readFile(path, "utf8")), title));
  }
  return reports.join("\n");
}

if (import.meta.main) {
  try {
    process.stdout.write(await summarizeFiles(Bun.argv.slice(2)));
  } catch {
    console.error("Expected matching live JSON reports in data/model-evaluation. Check paths, corpus and report contents.");
    process.exitCode = 1;
  }
}
