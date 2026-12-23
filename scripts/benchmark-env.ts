import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { z } from "zod";
import catalog from "../benchmarks/model-catalog.json";
import { validateCalibration, type Calibration } from "../src/calibration";
import { digest } from "../src/contracts";
import { loadWorkload, type Workload } from "./model-eval/corpus";
import { decisionMetrics } from "./model-eval/metrics";
import { forecast, shortlist, type Family, type Model, type Variant } from "./model-eval/plan";
import { baseline, depth, pairedRanking, quality } from "./model-eval/ranking";
import { review } from "./model-eval/review";
import { evaluate, type Progress } from "./model-eval/run";
import { tiers } from "./preprocessing/input";

const modelIdPattern = /^[a-z0-9.-]+\/[a-zA-Z0-9_.:-]+$/;
const optionalString = z.preprocess(
  (v) => (typeof v === "string" && !v.trim() ? undefined : v),
  z.string().trim().min(1).optional(),
);
const optionalInt = (min: number, max: number) =>
  z.preprocess(
    (v) => (typeof v === "string" && !v.trim() ? undefined : v),
    z.coerce.number().int().min(min).max(max).optional(),
  );

const envSchema = z.object({
  OPENROUTER_API_KEY: optionalString,
  OPENROUTER_CHAT_MODEL: optionalString.default("openai/gpt-4.1-mini"),
  OPENROUTER_EMBEDDING_MODEL: z.string().trim().optional(),
  OPENROUTER_RERANK_MODEL: optionalString,
  OPENROUTER_DECISION_MODEL: optionalString,
  OPENROUTER_NEXT_EMBEDDING_MODEL: optionalString,
  KG_DECISION_CALIBRATION_FILE: optionalString,
  KG_DIMENSIONS: optionalInt(1, 8192).default(1024),
  KG_INDEX_DIMENSIONS: optionalInt(1, 8192),
  KG_NEXT_DIMENSIONS: optionalInt(1, 8192),
  KG_NEXT_INDEX_DIMENSIONS: optionalInt(1, 8192),
  KG_RETRIEVAL_PLAN: z.preprocess(
    (v) => (typeof v === "string" && !v.trim() ? undefined : v),
    z.enum(["exact", "history", "dual"]).default("exact"),
  ),
  KG_RETRIEVAL_BUDGET: z.preprocess(
    (v) => (typeof v === "string" && !v.trim() ? undefined : v),
    z.enum(["fixed", "adaptive"]).default("fixed"),
  ),
  KG_DENSE_CANDIDATES: optionalInt(1, 1024).default(160),
  KG_TIMEOUT_MS: optionalInt(100, 120000).default(15000),
  KG_EVIDENCE_TIMEOUT_MS: optionalInt(100, 120000).default(1500),
});

export type Mode = "pipeline" | "independent" | "both";

export type ModelMetadata = Model & { inShortlist: boolean };

export type EnvBenchmarkConfig = {
  envFile: string;
  target: "primary" | "next";
  chatModel: string;
  embeddingModel?: ModelMetadata;
  rerankModel?: ModelMetadata;
  decisionModel?: ModelMetadata;
  configuredDimensions: number;
  requestedDimensions?: number;
  indexDimensions: number;
  retrievalPlan: "exact" | "history" | "dual";
  retrievalBudget: "fixed" | "adaptive";
  denseCandidates: number;
  embeddingTimeoutMs: number;
  evidenceTimeoutMs: number;
  calibration?: Calibration;
};

export function options(args: string[]) {
  const { values: v } = parseArgs({
    args,
    options: {
      "env-file": { type: "string" },
      tier: { type: "string" },
      split: { type: "string" },
      mode: { type: "string" },
      next: { type: "boolean" },
      "native-dimensions": { type: "boolean" },
      probe: { type: "boolean" },
      repeat: { type: "string" },
      "timeout-ms": { type: "string" },
      "evidence-timeout-ms": { type: "string" },
      live: { type: "boolean" },
      "max-calls": { type: "string" },
      report: { type: "string" },
    },
  });
  if (!v.live && v["max-calls"] !== undefined) throw new Error("Only live benchmarks have a request budget");
  if (v["env-file"] !== undefined && (!v["env-file"].trim() || v["env-file"].includes("\0")))
    throw new Error("Invalid --env-file path");
  if (v.report !== undefined && (!v.report.trim() || v.report.includes("\0")))
    throw new Error("Invalid --report path");
  return {
    envFile: v["env-file"]?.trim() ?? ".env",
    tier: z.enum(tiers).parse(v.tier ?? "core"),
    split: z.enum(["all", "new", "strict"]).parse(v.split ?? "all"),
    mode: z.enum(["pipeline", "independent", "both"]).parse(v.mode ?? "pipeline"),
    next: !!v.next,
    nativeDimensions: !!v["native-dimensions"],
    probe: !!v.probe,
    live: !!v.live,
    repeat: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .parse(v.repeat ?? 1),
    timeoutMs:
      v["timeout-ms"] === undefined
        ? undefined
        : z.coerce.number().int().min(100).max(120000).parse(v["timeout-ms"]),
    evidenceTimeoutMs:
      v["evidence-timeout-ms"] === undefined
        ? undefined
        : z.coerce.number().int().min(100).max(120000).parse(v["evidence-timeout-ms"]),
    maxCalls:
      v["max-calls"] === undefined
        ? undefined
        : z.coerce.number().int().min(1).max(100000).parse(v["max-calls"]),
    report: v.report?.trim(),
  };
}

function modelInfo(family: Family, id: string, shortlisted: Set<string>): ModelMetadata {
  if (!modelIdPattern.test(id)) throw new Error(`Invalid ${family} model ID: ${id}`);
  const entry = catalog.models.find((m) => m.family === family && m.id === id);
  return {
    family,
    id,
    usdPerMillionInput: entry?.usdPerMillionInput ?? null,
    inShortlist: shortlisted.has(`${family}:${id}`),
  };
}

export async function loadEnvConfig(
  args: Pick<
    ReturnType<typeof options>,
    "envFile" | "next" | "nativeDimensions" | "timeoutMs" | "evidenceTimeoutMs"
  >,
  overrides: Record<string, string | undefined> = process.env,
  deps: {
    readText?: (path: string) => Promise<string>;
    shortlistMarkdown?: string;
  } = {},
): Promise<{ config: EnvBenchmarkConfig; apiKey?: string }> {
  const readText = deps.readText ?? ((path: string) => readFile(path, "utf8"));
  let fileText: string;
  try {
    fileText = await readText(args.envFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && args.envFile === ".env") {
      fileText = "";
    } else {
      throw new Error(`Env file not found: ${args.envFile}`);
    }
  }
  const merged = { ...parseEnv(fileText), ...overrides };
  const parsed = envSchema.safeParse(merged);
  if (!parsed.success) {
    throw new Error(
      "Invalid env settings: " + parsed.error.issues.map((i) => i.path.join(".")).join(", "),
    );
  }
  const env = parsed.data;
  const shortlistText =
    deps.shortlistMarkdown ?? (await readFile("EVAL_SHORTLISTS.md", "utf8").catch(() => ""));
  const shortlisted = new Set<string>();
  if (shortlistText) {
    for (const m of shortlist(shortlistText)) shortlisted.add(`${m.family}:${m.id}`);
  }

  const hasNext = Boolean(
    env.OPENROUTER_NEXT_EMBEDDING_MODEL || env.KG_NEXT_DIMENSIONS || env.KG_NEXT_INDEX_DIMENSIONS,
  );
  if (args.next && !hasNext) {
    throw new Error("No migration target configured in env (OPENROUTER_NEXT_EMBEDDING_MODEL / KG_NEXT_*)");
  }

  // Match src/config.ts: default to text-embedding-3-small when omitted; allow explicit empty string to skip.
  const rawEmbedId =
    env.OPENROUTER_EMBEDDING_MODEL === undefined
      ? "openai/text-embedding-3-small"
      : env.OPENROUTER_EMBEDDING_MODEL || undefined;
  const embedId = args.next ? (env.OPENROUTER_NEXT_EMBEDDING_MODEL ?? rawEmbedId) : rawEmbedId;
  const configuredDimensions = args.next ? (env.KG_NEXT_DIMENSIONS ?? env.KG_DIMENSIONS) : env.KG_DIMENSIONS;
  const baseIndexWidth = env.KG_INDEX_DIMENSIONS ?? Math.min(env.KG_DIMENSIONS, 256);
  const indexDimensions = args.next
    ? (env.KG_NEXT_INDEX_DIMENSIONS ?? Math.min(configuredDimensions, baseIndexWidth))
    : baseIndexWidth;
  if (indexDimensions > configuredDimensions) {
    throw new Error("Configured index dimensions exceed KG_DIMENSIONS");
  }

  const embeddingModel = embedId ? modelInfo("embedding", embedId, shortlisted) : undefined;
  const rerankModel = env.OPENROUTER_RERANK_MODEL
    ? modelInfo("rerank", env.OPENROUTER_RERANK_MODEL, shortlisted)
    : undefined;
  const decisionModel = env.OPENROUTER_DECISION_MODEL
    ? modelInfo("decision", env.OPENROUTER_DECISION_MODEL, shortlisted)
    : undefined;
  if (!embeddingModel && !rerankModel && !decisionModel) {
    throw new Error("No evidence models configured in env");
  }

  let calibration: Calibration | undefined;
  if (env.KG_DECISION_CALIBRATION_FILE) {
    const raw = JSON.parse(await readText(env.KG_DECISION_CALIBRATION_FILE));
    calibration = validateCalibration(raw, decisionModel?.id);
  }

  const config: EnvBenchmarkConfig = {
    envFile: basename(args.envFile),
    target: args.next ? "next" : "primary",
    chatModel: env.OPENROUTER_CHAT_MODEL,
    ...(embeddingModel ? { embeddingModel } : {}),
    ...(rerankModel ? { rerankModel } : {}),
    ...(decisionModel ? { decisionModel } : {}),
    configuredDimensions,
    ...(embeddingModel && !args.nativeDimensions ? { requestedDimensions: configuredDimensions } : {}),
    indexDimensions,
    retrievalPlan: env.KG_RETRIEVAL_PLAN,
    retrievalBudget: env.KG_RETRIEVAL_BUDGET,
    denseCandidates: env.KG_DENSE_CANDIDATES,
    embeddingTimeoutMs: args.timeoutMs ?? env.KG_TIMEOUT_MS,
    evidenceTimeoutMs: args.evidenceTimeoutMs ?? env.KG_EVIDENCE_TIMEOUT_MS,
    ...(calibration ? { calibration } : {}),
  };
  return { config, apiKey: env.OPENROUTER_API_KEY };
}

export function buildVariants(config: EnvBenchmarkConfig, mode: Mode): Variant[] {
  const combined: Variant = {};
  const independents: Variant[] = [];
  if (config.embeddingModel) {
    const { family, id, usdPerMillionInput } = config.embeddingModel;
    combined.embedding = { family, id, usdPerMillionInput };
    independents.push({ embedding: combined.embedding });
  }
  if (config.rerankModel) {
    const { family, id, usdPerMillionInput } = config.rerankModel;
    combined.rerank = { family, id, usdPerMillionInput };
    independents.push({ rerank: combined.rerank });
  }
  if (config.decisionModel) {
    const { family, id, usdPerMillionInput } = config.decisionModel;
    combined.decision = { family, id, usdPerMillionInput };
    independents.push({ decision: combined.decision });
  }
  if (mode === "independent") return independents;
  if (mode === "pipeline" || independents.length <= 1) return [combined];
  return [combined, ...independents];
}

export type EnvBenchmarkReport = Awaited<ReturnType<typeof evaluate>> & {
  mode: "live";
  kind: "env-benchmark";
  timestamp: string;
  runtime: string;
  args: ReturnType<typeof options>;
  config: EnvBenchmarkConfig;
  inputs: string;
  plan: ReturnType<typeof forecast>;
  local: ReturnType<typeof baseline>;
};

type Trial = EnvBenchmarkReport["results"][number];
type Quality = Trial["quality"];
type Cell = string | number | undefined;

const trialName = (r: Trial) => r.models.join(" + ");
const score = (x?: number | null) => (x == null ? "—" : x.toFixed(3));
const usd = (x?: number | null) => (x == null ? "unknown" : String(Number(x.toPrecision(6))));

function table(headers: string[], rows: Cell[][]) {
  const row = (cells: Cell[]) => "| " + cells.map((x) => x ?? "—").join(" | ") + " |";
  return [row(headers), row(headers.map(() => "---")), ...rows.map(row)].join("\n");
}

function failures(r: Trial) {
  const counts = new Map<string, number>();
  for (const { ok, status, phase } of r.samples) {
    if (ok) continue;
    const reason = status === null ? "unsent" : status === 0 ? "no response" : "HTTP " + status;
    const key = phase + " " + reason;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, count]) => key + " × " + count).join(", ") || undefined;
}

function formatDelta(pair?: NonNullable<Trial["pairedVsBM25"]>["ndcg4"]) {
  if (!pair?.n) return "—";
  const interval = pair.interval95?.map((x) => score(x)).join(", ") ?? "—";
  return score(pair.delta) + " [" + interval + "]";
}

function retrievalRow(label: string, q: Quality, p?: Trial["pairedVsBM25"]) {
  const m = q.byDataset.musique?.at4;
  const l = q.byDataset.longmemeval?.at2;
  const overall = q.ranking.at4;
  return [
    label,
    m?.n,
    score(m?.allEvidence),
    formatDelta(p?.musiqueAll4),
    l?.n,
    score(l?.recall),
    formatDelta(p?.longMemEvalRecall2),
    overall.n,
    score(overall.ndcg),
    formatDelta(p?.ndcg4),
  ];
}

function depthBreakdownRow(label: string, q: Quality) {
  const r = q.ranking;
  return [
    label,
    r.at4.n,
    score(r.at1.recall),
    score(r.at2.recall),
    score(r.at4.recall),
    score(r.at4.allEvidence),
    score(r.at4.mrr),
    score(r.at4.ndcg),
  ];
}

function formatSelective(selectiveAccuracy: number | null, coverage: number | null) {
  if (coverage == null) return "—";
  const covPct = (coverage * 100).toFixed(0) + "%";
  return `${score(selectiveAccuracy)} (${covPct})`;
}

function decisionTable(
  task: "sufficiency" | "deprecation",
  local: Quality,
  trials: Trial[],
  work: Workload,
  calibratedThreshold?: number,
) {
  const sufficient = task === "sufficiency";
  const headers = [
    "Variant",
    "Threshold",
    "n",
    "Positives",
    "Brier",
    "ECE",
    "Accuracy",
    "FP",
    "Missed",
    ...(sufficient ? ["False accepts / abstentions"] : []),
    "Selective acc (<=0.2/>=0.8)",
  ];
  const rows: Cell[][] = [];
  const pushSummary = (
    label: string,
    threshold: number,
    d: NonNullable<Quality["sufficiency"]>,
    abstentions?: { n: number; falseAccepts: number },
  ) => {
    const fp = Math.round((d.n - d.positives) * (d.falsePositiveRate ?? 0));
    const missed = d.positives - Math.round(d.positives * (d.recall ?? 0));
    rows.push([
      label,
      threshold.toFixed(2),
      d.n,
      d.positives,
      score(d.brier),
      score(d.ece),
      score(d.accuracy),
      fp,
      missed,
      ...(sufficient ? [abstentions ? `${abstentions.falseAccepts}/${abstentions.n}` : "—"] : []),
      formatSelective(d.selectiveAccuracy, d.coverage),
    ]);
  };
  pushSummary(
    sufficient ? "BM25 + always sufficient" : "Never deprecate",
    0.5,
    local[task]!,
    local.abstentions,
  );
  for (const r of trials) {
    pushSummary(trialName(r), 0.5, r.quality[task]!, r.quality.abstentions);
    if (calibratedThreshold !== undefined && Math.abs(calibratedThreshold - 0.5) > 1e-9) {
      if (sufficient) {
        const labeled = r.predictions
          .filter((p) => p.probability !== undefined)
          .map((p) => {
            const g = work.gold.get(p.scope)!;
            return {
              probability: p.probability!,
              positive:
                !g.abstain && g.relevant.length > 0 && g.relevant.every((i) => p.order.slice(0, depth).includes(i)),
              abstain: g.abstain,
            };
          });
        const metrics = decisionMetrics(labeled, calibratedThreshold);
        const absRows = labeled.filter((x) => x.abstain);
        pushSummary(trialName(r) + " (calibrated)", calibratedThreshold, metrics, {
          n: absRows.length,
          falseAccepts: absRows.filter((x) => x.probability >= calibratedThreshold).length,
        });
      } else {
        const labeled = r.updates.map((u) => ({
          probability: u.probability,
          positive: work.deprecated.get(u.id)!,
        }));
        pushSummary(
          trialName(r) + " (calibrated)",
          calibratedThreshold,
          decisionMetrics(labeled, calibratedThreshold),
        );
      }
    }
  }
  return table(headers, rows);
}

function timingCell(t?: Trial["onlineLatency"]) {
  if (!t) return "—";
  return [t.n, ...[t.p50Ms, t.p95Ms, t.p99Ms].map((x) => x?.toFixed(2) ?? "—")].join(" / ");
}

function costRow(r: Trial, plan: EnvBenchmarkReport["plan"]) {
  const stages = r.breakdown;
  const reported = stages.reduce((sum, s) => sum + s.reportedCosts, 0);
  const subtotal = stages.reduce((sum, s) => sum + s.reportedSubtotalUsd, 0);
  const sum = (values: (number | null | undefined)[]) =>
    !values.length || values.some((v) => v == null)
      ? "unknown"
      : usd(values.reduce<number>((n, v) => n + v!, 0));
  const planned = sum(r.models.map((id) => plan.models.find((m) => m.id === id)?.estimatedInputUsd));
  const catalogEst = r.complete ? sum(stages.map((s) => s.inputAtCatalogRateUsd)) : "unknown";
  return [
    trialName(r),
    `${reported}/${r.samples.length}`,
    usd(reported ? subtotal : null),
    usd(r.billedUsd),
    planned,
    catalogEst,
    usd(r.usdPerThousandQueries),
  ];
}

function configSection(config: EnvBenchmarkConfig, actualDimensions?: number) {
  const formatModel = (m?: ModelMetadata) => {
    if (!m) return "disabled";
    const tags = [
      m.inShortlist ? "shortlist" : "custom",
      m.usdPerMillionInput == null ? "catalog rate unknown" : `$${m.usdPerMillionInput}/1M input`,
    ];
    return `\`${m.id}\` (${tags.join(", ")})`;
  };
  const dimText = !config.embeddingModel
    ? "— (embedding disabled)"
    : config.requestedDimensions === undefined
      ? `native (env KG_DIMENSIONS=${config.configuredDimensions} overridden by --native-dimensions)`
      : String(config.requestedDimensions);
  const rows: Cell[][] = [
    ["Env file", `\`${config.envFile}\` (${config.target} target)`],
    ["Embedding model", formatModel(config.embeddingModel)],
    ["Rerank model", formatModel(config.rerankModel)],
    ["Decision model", formatModel(config.decisionModel)],
    ["Embedding dimensions", actualDimensions ? `${dimText} · returned ${actualDimensions}d` : dimText],
    ["Index prefix width (KG_INDEX_DIMENSIONS)", `${config.indexDimensions}d`],
    ["Retrieval policy", `plan=\`${config.retrievalPlan}\`, budget=\`${config.retrievalBudget}\`, denseCandidates=${config.denseCandidates}`],
    ["Timeouts", `embedding=${config.embeddingTimeoutMs} ms (\`KG_TIMEOUT_MS\`), evidence=${config.evidenceTimeoutMs} ms (\`KG_EVIDENCE_TIMEOUT_MS\`)`],
    ["Chat model (reference only)", `\`${config.chatModel}\` (not exercised by section-level evidence benchmark)`],
  ];
  if (config.calibration) {
    const parts = Object.entries(config.calibration).map(
      ([task, c]) => `${task}=${c.threshold} (${c.dataset})`,
    );
    rows.push(["Decision calibration", parts.join(", ")]);
  }
  return ["## Configuration", table(["Setting", "Value"], rows)].join("\n\n");
}

function qualitySections(
  eligible: Trial[],
  local: Quality,
  work: Workload,
  config: EnvBenchmarkConfig,
  heading = "##",
) {
  const sections: string[] = [];
  const ranked = eligible.filter((r) => r.pairedVsBM25);
  if (ranked.length) {
    const retrievalRows: Cell[][] = [retrievalRow("BM25", local)];
    const depthRows: Cell[][] = [depthBreakdownRow("BM25", local)];
    for (const r of ranked) {
      const fusedFinal = Boolean(r.dimensions && !r.breakdown.some((s) => s.phase === "rerank"));
      if (r.dimensions) {
        const densePreds = r.predictions.map((p) => ({ scope: p.scope, order: p.dense! }));
        const denseQ = quality(work, densePreds, [], false);
        retrievalRows.push(retrievalRow(`${trialName(r)} (dense only)`, denseQ, pairedRanking(work, densePreds)));
        depthRows.push(depthBreakdownRow(`${trialName(r)} (dense only)`, denseQ));
        if (r.predictions.length && r.predictions.every((p) => p.prefix !== undefined)) {
          const prefixPreds = r.predictions.map((p) => ({ scope: p.scope, order: p.prefix! }));
          const prefixQ = quality(work, prefixPreds, [], false);
          const label = `${trialName(r)} (prefix ${config.indexDimensions}d)`;
          retrievalRows.push(retrievalRow(label, prefixQ, pairedRanking(work, prefixPreds)));
          depthRows.push(depthBreakdownRow(label, prefixQ));
        }
        if (!fusedFinal) {
          const hybridPreds = r.predictions.map((p) => ({ scope: p.scope, order: p.hybrid! }));
          const hybridQ = quality(work, hybridPreds, [], false);
          retrievalRows.push(retrievalRow(`${trialName(r)} (fused)`, hybridQ, pairedRanking(work, hybridPreds)));
          depthRows.push(depthBreakdownRow(`${trialName(r)} (fused)`, hybridQ));
        }
      }
      const finalLabel = `${trialName(r)} (${fusedFinal ? "fused, final" : "final"})`;
      retrievalRows.push(retrievalRow(finalLabel, r.quality, r.pairedVsBM25));
      depthRows.push(depthBreakdownRow(finalLabel, r.quality));
    }
    sections.push(
      heading + " Retrieval",
      "Paired changes vs BM25 include 95% bootstrap intervals (2,000 resamples). Fusion combines BM25 and dense ranks (RRF k=60).",
      table(
        [
          "Variant",
          "n",
          "MuSiQue all@4",
          "Δ [95%]",
          "n",
          "LongMemEval recall@2",
          "Δ [95%]",
          "n",
          "Overall nDCG@4",
          "Δ [95%]",
        ],
        retrievalRows,
      ),
      heading + " Retrieval depth breakdown",
      table(
        ["Variant", "n", "Recall@1", "Recall@2", "Recall@4", "All@4", "MRR@4", "nDCG@4"],
        depthRows,
      ),
    );
  }
  const classified = eligible.filter((r) => r.quality.sufficiency);
  if (classified.length) {
    sections.push(
      heading + " Evidence sufficiency",
      decisionTable("sufficiency", local, classified, work, config.calibration?.sufficient?.threshold),
      heading + " Relationship deprecation",
      decisionTable("deprecation", local, classified, work, config.calibration?.deprecate?.threshold),
    );
  }
  return sections;
}

function diagnosticSection(eligible: Trial[], work: Workload) {
  if (!eligible.length) return [];
  const blocks: string[] = [
    "## Per-case diagnostics",
    "Anonymized scope and claim IDs only; question text, passages and gold spans are omitted.",
  ];
  for (const r of eligible) {
    const rev = review(work, r);
    const lines: string[] = [
      `### ${trialName(r)}`,
      `- Retrieval vs BM25: **${rev.gains.length} gain(s)**, **${rev.losses.length} loss(es)**`,
    ];
    if (r.quality.sufficiency) {
      lines.push(
        `- Sufficiency @ 0.5: **${rev.falseAcceptances.length} false acceptance(s)** (${rev.falseAcceptances.filter((x) => x.abstain).length} on abstentions), **${rev.falseRejections.length} false rejection(s)**`,
        `- Deprecation @ 0.5: **${rev.falseRetirements.length} false retirement(s)**, **${rev.missedRetirements.length} missed retirement(s)**`,
      );
    }
    if (rev.gains.length || rev.losses.length) {
      const changeRows: Cell[][] = [
        ...rev.gains.map((c) => ["gain", `\`${c.scope}\``, c.dataset, c.type, c.before.toFixed(3), c.after.toFixed(3)]),
        ...rev.losses.map((c) => ["loss", `\`${c.scope}\``, c.dataset, c.type, c.before.toFixed(3), c.after.toFixed(3)]),
      ];
      lines.push("", table(["Change", "Scope", "Dataset", "Type", "BM25", "Final"], changeRows));
    }
    if (rev.falseAcceptances.length) {
      lines.push(
        "",
        "False acceptances: " +
          rev.falseAcceptances.map((x) => `\`${x.scope}\`${x.abstain ? " (abstain)" : ""}`).join(", "),
      );
    }
    if (rev.falseRejections.length) {
      lines.push("", "False rejections: " + rev.falseRejections.map((x) => `\`${x.scope}\``).join(", "));
    }
    if (rev.falseRetirements.length) {
      lines.push("", "False retirements: " + rev.falseRetirements.map((id) => `\`${id.slice(0, 12)}\``).join(", "));
    }
    if (rev.missedRetirements.length) {
      lines.push("", "Missed retirements: " + rev.missedRetirements.map((id) => `\`${id.slice(0, 12)}\``).join(", "));
    }
    blocks.push(lines.join("\n"));
  }
  return blocks;
}

export function renderEnvReport(
  report: EnvBenchmarkReport,
  work: Workload,
  strictWork?: Workload,
): string {
  const { args, config, local, results, plan } = report;
  const eligible = results.filter((r) => r.complete && !args.probe);
  const count = (n: number, noun: string, suffix = "s") => `${n} ${noun}${n === 1 ? "" : suffix}`;
  const actualDims = results.find((r) => r.dimensions !== undefined)?.dimensions;
  const meta = [
    `${args.tier} / ${args.split}`,
    `mode: ${args.mode}`,
    count(plan.qa, "question"),
    count(plan.priorClaims, "prior claim"),
    count(plan.repeat, "pass", "es"),
    `${report.sent}/${count(plan.calls, "request")} sent`,
    ...(report.halted ? ["halted"] : []),
  ].join(" · ");

  const sections: string[] = [
    "# Environment Configuration Benchmark Report",
    `${report.timestamp} · Bun ${report.runtime} · ${meta}`,
    `Input digest \`${report.inputs}\``,
    args.probe
      ? "Compatibility probe only. Quality metrics are excluded."
      : "Quality includes only complete variants, scored on the first pass.",
    configSection(config, actualDims),
    "## Run status",
    table(
      ["Variant", "Status", "Dimensions", "Attempts / planned", "Failed cases", "Failed attempts"],
      results.map((r) => [
        trialName(r),
        r.complete ? "Complete" : "Incomplete",
        r.dimensions,
        `${r.samples.length}/${r.expected}`,
        r.failedCases,
        failures(r),
      ]),
    ),
    ...qualitySections(eligible, local.quality, work, config),
  ];

  const phases = [...new Set(results.flatMap((r) => r.breakdown.map((s) => s.phase)))];
  const latencyNotes: string[] = [
    "Each cell shows `n / p50 / p95 / p99`. Online QA excludes indexing and deprecation.",
  ];
  const maxOnlineN = Math.max(0, ...results.map((r) => r.onlineLatency.n));
  if (maxOnlineN < 100) {
    latencyNotes.push(
      `Sample count (${maxOnlineN}) is below 100; high percentiles are exploratory and unsuitable for SLA targets.`,
    );
  }
  const deadlineBreaches = results.flatMap((r) =>
    r.breakdown
      .filter((s) => {
        const limit = s.phase === "index" || s.phase === "query" ? config.embeddingTimeoutMs : config.evidenceTimeoutMs;
        return s.latency.p95Ms !== null && s.latency.p95Ms > limit;
      })
      .map((s) => `${trialName(r)} [${s.phase}] p95 ${s.latency.p95Ms!.toFixed(1)} ms`),
  );
  if (deadlineBreaches.length) {
    latencyNotes.push("Deadline warning (p95 exceeded configured timeout): " + deadlineBreaches.join("; "));
  }
  sections.push(
    "## Latency (ms)",
    latencyNotes.join(" "),
    table(
      ["Variant", "Online QA", ...phases],
      [
        ["BM25", timingCell(local.latency), ...phases.map(() => "—")],
        ...results.map((r) => [
          trialName(r),
          timingCell(r.onlineLatency),
          ...phases.map((phase) => timingCell(r.breakdown.find((s) => s.phase === phase)?.latency)),
        ]),
      ],
    ),
    "## Cost (USD)",
    "Coverage counts provider-reported costs over attempts. Planned input uses ~4 UTF-16 chars/token at catalog rates.",
    table(
      [
        "Variant",
        "Coverage",
        "Reported subtotal",
        "Billed total",
        "Planned input",
        "Metered input estimate",
        "Online / 1k QA",
      ],
      results.map((r) => costRow(r, plan)),
    ),
    ...diagnosticSection(eligible, work),
  );

  if (strictWork && args.tier === "expanded" && args.split === "new" && !args.probe && eligible.length) {
    const scopes = new Set(strictWork.qa.map((q) => q.scope));
    const strictTrials = eligible.map((r) => {
      const { quality: q, pairedVsBM25 } = review(strictWork, r);
      return {
        ...r,
        quality: q,
        pairedVsBM25: r.pairedVsBM25 ? pairedVsBM25 : undefined,
        predictions: r.predictions.filter((p) => scopes.has(p.scope)),
      };
    });
    sections.push(
      "## Strict subset quality",
      `Reused predictions for ${strictWork.qa.length} questions and ${strictWork.updates.length} prior claims. Timing and costs above cover the full run.`,
      ...qualitySections(strictTrials, baseline(strictWork).quality, strictWork, config, "###"),
    );
  }
  return sections.join("\n\n") + "\n";
}

export function renderDryRunReport(
  args: ReturnType<typeof options>,
  config: EnvBenchmarkConfig,
  plan: ReturnType<typeof forecast>,
  local: ReturnType<typeof baseline>,
  inputs: string,
): string {
  const sections = [
    "# Environment Configuration Benchmark Forecast (Dry Run)",
    `${args.tier} / ${args.split} · mode: ${args.mode} · ${plan.qa} questions · ${plan.priorClaims} prior claims · ${plan.repeat} pass(es) · 0 live requests sent`,
    `Input digest \`${inputs}\``,
    "Dry run only. Re-run with `--live` to execute against OpenRouter and generate live results.",
    configSection(config),
    "## Planned requests",
    table(
      ["Family", "Model", "Calls", "Approx. input tokens", "Estimated input USD"],
      plan.models.map((m) => [m.family, `\`${m.id}\``, m.calls, m.approxTokens, usd(m.estimatedInputUsd)]),
    ),
    `Total planned requests: **${plan.calls}** · Estimated input USD: **${usd(plan.estimatedInputUsd)}**`,
    "## Offline BM25 baseline",
    table(
      ["Dataset / Metric", "Value"],
      [
        ["MuSiQue all@4", score(local.quality.byDataset.musique?.at4.allEvidence)],
        ["LongMemEval recall@2", score(local.quality.byDataset.longmemeval?.at2.recall)],
        ["Overall nDCG@4", score(local.quality.ranking.at4.ndcg)],
        [
          "BM25 + always sufficient accuracy",
          `${score(local.quality.sufficiency?.accuracy)} (${local.quality.sufficiency?.positives ?? 0}/${local.quality.sufficiency?.n ?? 0} positives)`,
        ],
        [
          "Never deprecate accuracy",
          `${score(local.quality.deprecation?.accuracy)} (${local.quality.deprecation?.positives ?? 0}/${local.quality.deprecation?.n ?? 0} positives)`,
        ],
      ],
    ),
  ];
  return sections.join("\n\n") + "\n";
}

async function envProgressJournal(
  path: string,
  args: ReturnType<typeof options>,
  config: EnvBenchmarkConfig,
  plan: ReturnType<typeof forecast>,
  inputs: string,
) {
  const header = { kind: "header", args, config, plan, inputs };
  await writeFile(path, JSON.stringify(header) + "\n", { mode: 0o600, flag: "wx" });
  return (progress: Progress) => appendFile(path, JSON.stringify(progress) + "\n", { mode: 0o600 });
}

export async function runEnvBenchmark(
  args: ReturnType<typeof options>,
  deps: {
    overrides?: Record<string, string | undefined>;
    fetcher?: typeof fetch;
    load?: typeof loadWorkload;
    readText?: (path: string) => Promise<string>;
    shortlistMarkdown?: string;
    outDir?: string;
    now?: () => Date;
  } = {},
) {
  const { config, apiKey } = await loadEnvConfig(args, deps.overrides, {
    readText: deps.readText,
    shortlistMarkdown: deps.shortlistMarkdown,
  });
  const variants = buildVariants(config, args.mode);
  const load = deps.load ?? loadWorkload;
  const work = await load(args.tier, args.split);
  if (args.probe) {
    work.qa = work.qa.slice(0, 1);
    work.updates = work.updates.slice(0, 1);
  }
  const plan = forecast(variants, work, args.repeat);
  const local = baseline(work);
  const inputs = digest([work.qa, work.updates]);

  if (!args.live) {
    const markdown = renderDryRunReport(args, config, plan, local, inputs);
    return { mode: "dry-run" as const, config, variants, plan, local, inputs, markdown };
  }

  const maxCalls = args.maxCalls ?? plan.calls;
  if (plan.calls > maxCalls) throw new Error(`Planned requests (${plan.calls}) exceed --max-calls (${maxCalls})`);
  if (!apiKey?.trim()) throw new Error("Missing OPENROUTER_API_KEY in env configuration");

  const ts = (deps.now ?? (() => new Date()))();
  const outDir = deps.outDir ?? "data/model-evaluation";
  const prefix = `${outDir}/env-${args.tier}-${args.split}-${ts.getTime()}`;
  await mkdir(outDir, { recursive: true });
  const journalPath = prefix + ".progress.ndjson";
  const jsonPath = prefix + ".json";
  const reportPath = args.report ?? prefix + ".md";

  const onProgress = await envProgressJournal(journalPath, args, config, plan, inputs);
  const prefixDimensions =
    config.embeddingModel &&
    (config.requestedDimensions === undefined || config.indexDimensions < config.requestedDimensions)
      ? config.indexDimensions
      : undefined;

  const run = await evaluate(
    work,
    variants,
    {
      apiKey: apiKey.trim(),
      timeoutMs: config.embeddingTimeoutMs,
      evidenceTimeoutMs: config.evidenceTimeoutMs,
      dimensions: config.requestedDimensions,
      prefixDimensions,
      maxCalls,
      repeat: args.repeat,
      onProgress,
    },
    deps.fetcher,
  );

  const report: EnvBenchmarkReport = {
    mode: "live",
    kind: "env-benchmark",
    timestamp: ts.toISOString(),
    runtime: Bun.version,
    args,
    config,
    inputs,
    plan,
    local,
    ...run,
  };
  await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", { mode: 0o600, flag: "wx" });

  const strictWork =
    args.tier === "expanded" && args.split === "new" && !args.probe
      ? await load("expanded", "strict")
      : undefined;
  const markdown = renderEnvReport(report, work, strictWork);
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, markdown, { mode: args.report ? undefined : 0o600 });

  return { mode: "live" as const, report, markdown, jsonPath, reportPath, journalPath };
}

async function main() {
  const args = options(Bun.argv.slice(2));
  const result = await runEnvBenchmark(args);
  if (result.mode === "dry-run") {
    console.log("Resolved configuration from " + result.config.envFile + ":");
    console.table(
      result.plan.models.map((m) => ({
        family: m.family,
        model: m.id,
        calls: m.calls,
        approxTokens: m.approxTokens,
        estimatedInputUsd: m.estimatedInputUsd?.toFixed(6) ?? "unknown",
      })),
    );
    console.log({
      tier: args.tier,
      split: args.split,
      mode: args.mode,
      dimensions: result.config.requestedDimensions ?? "native",
      indexDimensions: result.config.indexDimensions,
      embeddingTimeoutMs: result.config.embeddingTimeoutMs,
      evidenceTimeoutMs: result.config.evidenceTimeoutMs,
      plannedRequests: result.plan.calls,
      estimatedInputUsd: result.plan.estimatedInputUsd,
    });
    if (args.report) {
      await mkdir(dirname(args.report), { recursive: true });
      await writeFile(args.report, result.markdown);
      console.log({ dryRunReport: args.report });
    } else {
      const extra = [
        args.envFile !== ".env" ? `--env-file ${args.envFile}` : "",
        `--tier ${args.tier}`,
        args.split !== "all" ? `--split ${args.split}` : "",
        args.mode !== "pipeline" ? `--mode ${args.mode}` : "",
        args.next ? "--next" : "",
        args.nativeDimensions ? "--native-dimensions" : "",
        args.probe ? "--probe" : "",
        args.repeat !== 1 ? `--repeat ${args.repeat}` : "",
        `--live --max-calls ${result.plan.calls}`,
      ]
        .filter(Boolean)
        .join(" ");
      console.log("Dry run complete. Run live with:\n  bun run benchmark:env -- " + extra);
    }
    return;
  }

  console.table(
    result.report.results.map((r) => ({
      models: r.models.join(" + "),
      complete: r.complete,
      dimensions: r.dimensions ?? "—",
      billedUsd: r.billedUsd,
      p50Ms: r.onlineLatency.p50Ms?.toFixed(1),
      p95Ms: r.onlineLatency.p95Ms?.toFixed(1),
      musiqueAll4: r.quality.byDataset.musique?.at4.allEvidence?.toFixed(3),
      longMemRecall2: r.quality.byDataset.longmemeval?.at2.recall?.toFixed(3),
      ndcg4: r.quality.ranking.at4.ndcg?.toFixed(3),
      brier: r.quality.sufficiency?.brier?.toFixed(3),
      deprecateBrier: r.quality.deprecation?.brier?.toFixed(3),
    })),
  );
  console.log({
    jsonReport: result.jsonPath,
    markdownReport: result.reportPath,
    sent: result.report.sent,
    halted: result.report.halted,
  });
  if (result.report.results.some((r) => !r.complete)) process.exitCode = 2;
}

if (import.meta.main) {
  await main().catch((error) => {
    const message = error instanceof Error ? error.message : "";
    const safe =
      /^(Only live benchmarks|Invalid --|Env file not found|Invalid env settings|Invalid (embedding|rerank|decision) model ID|No migration target|Configured index dimensions|No evidence models|Planned requests|Missing OPENROUTER_API_KEY|Strict split requires|Invalid decision calibration|Duplicate calibration|Decision calibration failed)/;
    console.error(
      safe.test(message)
        ? message
        : "Environment benchmark failed. Check env configuration, corpus inputs and local storage.",
    );
    process.exitCode = 1;
  });
}
