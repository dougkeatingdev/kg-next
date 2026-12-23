import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { parseArgs, parseEnv } from "node:util";
import { z } from "zod";
import catalog from "../benchmarks/model-catalog.json";
import { digest } from "../src/contracts";
import { loadWorkload } from "./model-eval/corpus";
import { selection, forecast } from "./model-eval/plan";
import { baseline } from "./model-eval/ranking";
import { evaluate, type Progress } from "./model-eval/run";
import { tiers } from "./preprocessing/input";

export function options(args: string[]) {
  const { values: v } = parseArgs({
    args,
    options: {
      tier: { type: "string" },
      split: { type: "string" },
      models: { type: "string" },
      pipeline: { type: "boolean" },
      probe: { type: "boolean" },
      repeat: { type: "string" },
      live: { type: "boolean" },
      "max-calls": { type: "string" },
      "timeout-ms": { type: "string" },
      baseline: { type: "boolean" },
      "check-network": { type: "boolean" },
    },
  });
  if ((v.baseline || v["check-network"]) && Object.keys(v).length !== 1)
    throw new Error("Use a separate command for baseline or connectivity");
  if (v.live && (!v.tier || !v["max-calls"]))
    throw new Error("Live comparisons require --tier and --max-calls");
  if (!v.live && v["max-calls"] !== undefined) throw new Error("Only live comparisons have a request budget");
  if (v.models !== undefined && !v.models.trim()) throw new Error("Select nonempty model IDs");
  return {
    tier: z.enum(tiers).parse(v.tier ?? "smoke"),
    split: z.enum(["all", "new", "strict"]).parse(v.split ?? "all"),
    models: v.models,
    pipeline: !!v.pipeline,
    probe: !!v.probe,
    live: !!v.live,
    baseline: !!v.baseline,
    check: !!v["check-network"],
    repeat: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .parse(v.repeat ?? 1),
    timeoutMs: z.coerce
      .number()
      .int()
      .min(100)
      .max(120000)
      .parse(v["timeout-ms"] ?? 15000),
    maxCalls: v.live ? z.coerce.number().int().min(1).max(100000).parse(v["max-calls"]) : 0,
  };
}

export async function progressJournal(
  path: string,
  args: ReturnType<typeof options>,
  plan: ReturnType<typeof forecast>,
  inputs: string,
) {
  const { tier, split, models, pipeline, probe, repeat, timeoutMs, maxCalls } = args;
  const header = {
    kind: "header",
    args: { tier, split, models, pipeline, probe, repeat, timeoutMs, maxCalls },
    plan,
    inputs,
  };
  await writeFile(path, JSON.stringify(header) + "\n", { mode: 0o600, flag: "wx" });
  return (progress: Progress) => appendFile(path, JSON.stringify(progress) + "\n", { mode: 0o600 });
}

async function checkNetwork() {
  const listed = await selection();
  const found = new Set<string>();
  for (const url of catalog.sources) {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) }).catch(
      () => null,
    );
    if (!response?.ok) {
      console.error(
        "Cannot reach the public OpenRouter catalog",
        url,
        response?.status ?? "network or DNS error",
      );
      process.exitCode = 1;
      return;
    }
    const result = z.object({ data: z.array(z.object({ id: z.string() })) }).parse(await response.json());
    for (const item of result.data) found.add(item.id);
  }
  const missing = listed.flatMap((v) => Object.values(v).map((m) => m.id)).filter((id) => !found.has(id));
  console.log({ reachable: true, listed: listed.length, missing });
  if (missing.length) process.exitCode = 2;
}

async function main() {
  const args = options(Bun.argv.slice(2));
  if (args.check) return checkNetwork();
  const variants = await selection(args.models, args.pipeline);
  if (args.baseline) {
    const reports = [];
    for (const tier of tiers) {
      for (const split of ["all", "new", "strict"] as const) {
        if ((tier === "smoke" && split === "new") || (tier !== "expanded" && split === "strict")) continue;
        const work = await loadWorkload(tier, split);
        const plan = forecast(variants, work);
        const local = baseline(work);
        reports.push({ tier, split, plan, local });
      }
    }
    console.table(
      reports.map(({ tier, split, plan, local }) => ({
        tier,
        split,
        qa: plan.qa,
        priorClaims: plan.priorClaims,
        calls: plan.calls,
        estimatedInputUsd: plan.estimatedInputUsd?.toFixed(4),
        recall2: local.quality.ranking.at2.recall?.toFixed(3),
        all4: local.quality.ranking.at4.allEvidence?.toFixed(3),
      })),
    );
    await writeFile(
      "benchmarks/model-evaluation.json",
      JSON.stringify({ mode: "offline", runtime: Bun.version, reports }, null, 2) + "\n",
    );
    return;
  }
  const work = await loadWorkload(args.tier, args.split);
  if (args.probe) {
    work.qa = work.qa.slice(0, 1);
    work.updates = work.updates.slice(0, 1);
  }
  const plan = forecast(variants, work, args.repeat);
  console.table(
    plan.models.map((m) => ({
      model: m.id,
      calls: m.calls,
      approxTokens: m.approxTokens,
      estimatedInputUsd: m.estimatedInputUsd?.toFixed(6),
    })),
  );
  console.log({ plannedRequests: plan.calls, estimatedInputUsd: plan.estimatedInputUsd });
  if (!args.live) return;
  if (plan.calls > args.maxCalls) throw new Error("Planned requests exceed --max-calls");
  const apiKey =
    process.env.OPENROUTER_API_KEY ??
    parseEnv(await readFile(".env", "utf8").catch(() => "")).OPENROUTER_API_KEY;
  if (!apiKey?.trim()) throw new Error("Missing OPENROUTER_API_KEY");
  await mkdir("data/model-evaluation", { recursive: true });
  const prefix = `data/model-evaluation/${args.tier}-${args.split}-${Date.now()}`;
  const inputs = digest([work.qa, work.updates]);
  const run = await evaluate(work, variants, {
    onProgress: await progressJournal(prefix + ".progress.ndjson", args, plan, inputs),
    apiKey: apiKey.trim(),
    maxCalls: args.maxCalls,
    timeoutMs: args.timeoutMs,
    repeat: args.repeat,
  });
  const file = prefix + ".json";
  await writeFile(
    file,
    JSON.stringify(
      { mode: "live", runtime: Bun.version, args, inputs, plan, local: baseline(work), ...run },
      null,
      2,
    ) + "\n",
    { mode: 0o600, flag: "wx" },
  );
  console.table(
    run.results.map((r) => ({
      models: r.models.join(" + "),
      complete: r.complete,
      billedUsd: r.billedUsd,
      p50Ms: r.onlineLatency.p50Ms?.toFixed(1),
      p95Ms: r.onlineLatency.p95Ms?.toFixed(1),
      recall2: r.quality.ranking.at2.recall?.toFixed(3),
      all4: r.quality.ranking.at4.allEvidence?.toFixed(3),
      brier: r.quality.sufficiency?.brier?.toFixed(3),
      deprecateBrier: r.quality.deprecation?.brier?.toFixed(3),
    })),
  );
  console.log({ file, sent: run.sent, halted: run.halted });
  if (run.results.some((r) => !r.complete)) process.exitCode = 2;
}

if (import.meta.main)
  await main().catch((error) => {
    const message = error instanceof Error ? error.message : "";
    const safe =
      /^(Live comparisons require|Missing OPENROUTER_API_KEY|Planned requests exceed|Select two or three|Unknown shortlist ID|Strict split requires|Duplicate model)/;
    console.error(
      safe.test(message)
        ? message
        : "Evaluation failed. Check flags, model catalog, corpus inputs and local storage.",
    );
    process.exitCode = 1;
  });
