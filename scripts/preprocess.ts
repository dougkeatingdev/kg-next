import { mkdir, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { environment } from "../src/config";
import { agreement, metered } from "./preprocessing/live";
import { ChunkCache } from "./preprocessing/cache";
import { loadTier, tiers } from "./preprocessing/input";
import { planCase, profiles, summarize } from "./preprocessing/plan";
import { fill, parallel, stageBatch, type Draft } from "./preprocessing/run";
import { benchmark } from "./preprocessing/benchmark";

export function options(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      tier: { type: "string" },
      profile: { type: "string" },
      workers: { type: "string" },
      "max-calls": { type: "string" },
      "timeout-ms": { type: "string" },
      live: { type: "boolean" },
      benchmark: { type: "boolean" },
      replay: { type: "boolean" },
    },
  });
  const modes = [values.live, values.replay, values.benchmark].filter(Boolean);
  if (modes.length > 1) throw new Error("Choose only one execution mode");
  if (values.benchmark && (values.tier || values.profile))
    throw new Error("Benchmark compares both profiles on all tiers");
  if (values.live && (!values.tier || !values["max-calls"]))
    throw new Error("--live requires --tier and --max-calls");
  if (!values.live && values["max-calls"] !== undefined) throw new Error("--max-calls requires --live");
  if (!values.live && values["timeout-ms"] !== undefined) throw new Error("--timeout-ms requires --live");
  return {
    tier: values.tier === undefined ? undefined : z.enum(tiers).parse(values.tier),
    profile: z
      .enum([...profiles, "both"])
      .parse(values.profile ?? (values.live || values.replay ? "packed" : "both")),
    timeoutMs: z.coerce.number().int().min(100).max(120_000).optional().parse(values["timeout-ms"]),
    workers: z.coerce
      .number()
      .int()
      .min(1)
      .max(8)
      .parse(values.workers ?? 4),
    maxCalls: values.live ? z.coerce.number().int().min(1).max(1000).parse(values["max-calls"]) : 0,
    live: !!values.live,
    replay: !!values.replay,
    benchmark: !!values.benchmark,
  };
}

async function main() {
  const args = options(Bun.argv.slice(2));
  if (args.benchmark) {
    const report = await benchmark(args.workers);
    await writeFile("benchmarks/preprocessing.json", JSON.stringify(report, null, 2) + "\n");
    console.log("Offline timings and request counts saved in benchmarks/preprocessing.json");
    return;
  }
  const selected = args.profile === "both" ? profiles : ([args.profile] as const);
  if (!args.live && !args.replay) {
    const table = [];
    for (const profile of selected) {
      const previous = new Set<string>();
      for (const tier of args.tier ? [args.tier] : tiers) {
        const plans = (await loadTier(tier)).map((row) => planCase(row, profile, "offline"));
        table.push({ tier, profile, ...summarize(plans), additionalCalls: summarize(plans, previous).calls });
        for (const plan of plans) for (const chunk of plan.chunks) previous.add(chunk.key);
      }
    }
    console.table(table);
    return;
  }
  const meter = metered(args.maxCalls);
  if (args.timeoutMs) process.env.KG_TIMEOUT_MS = String(args.timeoutMs);
  const { graph } = await environment(meter);
  if (args.live && !graph.inference) throw new Error("Set OPENROUTER_API_KEY for live extraction");
  const model = graph.extractionModel!;
  const tier = args.tier ?? "smoke";
  const corpus = await loadTier(tier);
  const variants = selected.map((profile) => ({
    profile,
    plans: corpus.map((row) => planCase(row, profile, model)),
  }));
  const dir = "data/preprocessing";
  const start = performance.now();
  const { rows, stats } = await fill(
    variants.flatMap((v) => v.plans),
    new ChunkCache(dir + "/chunks"),
    args.workers,
    args.live ? { extract: meter.extract(graph.inference!), maxCalls: args.maxCalls } : undefined,
  );
  await mkdir(dir + "/drafts", { recursive: true });
  const results = [];
  const staged: Draft[][] = [];
  for (const { profile, plans } of variants) {
    const ready = plans.filter((item) => item.chunks.every((c) => rows.has(c.key)));
    const batch = await stageBatch(ready, rows, args.workers);
    staged.push(batch);
    const drafts = await parallel(batch, args.workers, async (draft) => {
      await writeFile(`${dir}/drafts/${draft.stage}.json`, JSON.stringify(draft) + "\n", { mode: 0o600 });
      return { scope: draft.scope, stage: draft.stage, proposals: draft.proposals.length };
    });
    const incomplete = plans.filter((item) => !ready.includes(item)).map((item) => item.request.scope);
    const summary = {
      profile,
      staged: drafts.length,
      incomplete: incomplete.length,
      proposals: drafts.reduce((n, d) => n + d.proposals, 0),
      ...summarize(plans),
      ...meter.report(plans),
    };
    results.push({ summary, drafts, incomplete });
    console.log(summary);
  }
  const report = {
    tier,
    model,
    workers: args.workers,
    ...stats,
    ...meter.report(),
    agreement: staged.length === 2 ? agreement(staged[0]!, staged[1]!) : undefined,
    elapsedMs: Math.round(performance.now() - start),
  };
  const file = `${dir}/${tier}-${args.profile}-${Date.now()}.json`;
  await writeFile(file, JSON.stringify({ report, results }, null, 2) + "\n");
  console.log({ ...report, file });
  if (results.some((r) => r.incomplete.length)) process.exitCode = 2;
}

if (import.meta.main) {
  await main().catch(() => {
    console.error(
      "Preprocessing failed. Check arguments, corpus files, model configuration and local storage.",
    );
    process.exitCode = 1;
  });
}
