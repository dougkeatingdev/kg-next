import type { options } from "../evaluate-models";
import type { forecast } from "./plan";
import type { Workload } from "./corpus";
import { type baseline, pairedRanking, quality } from "./ranking";
import type { evaluate } from "./run";

export type LiveReport = Awaited<ReturnType<typeof evaluate>> & {
  mode: "live";
  runtime: string;
  args: ReturnType<typeof options>;
  inputs: string;
  plan: ReturnType<typeof forecast>;
  local: ReturnType<typeof baseline>;
};

type Trial = LiveReport["results"][number];
type Quality = Trial["quality"];
type Cell = string | number | undefined;
const name = (r: Trial) => r.models.join(" + ");
const score = (x?: number | null) => x?.toFixed(3) ?? "—";
const usd = (x?: number | null) => x == null ? "unknown" : String(Number(x.toPrecision(6)));

function table(headers: string[], rows: Cell[][]) {
  const row = (cells: Cell[]) => "| " + cells.map(x => x ?? "—").join(" | ") + " |";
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

function delta(pair?: NonNullable<Trial["pairedVsBM25"]>["ndcg4"]) {
  if (!pair?.n) return "—";
  const interval = pair.interval95?.map(x => score(x)).join(", ") ?? "—";
  return score(pair.delta) + " [" + interval + "]";
}

function retrieval(label: string, q: Quality, p?: Trial["pairedVsBM25"]) {
  const m = q.byDataset.musique?.at4;
  const l = q.byDataset.longmemeval?.at2;
  const overall = q.ranking.at4;
  return [
    label, m?.n, score(m?.allEvidence), delta(p?.musiqueAll4),
    l?.n, score(l?.recall), delta(p?.longMemEvalRecall2),
    overall.n, score(overall.ndcg), delta(p?.ndcg4),
  ];
}

function decisions(task: "sufficiency" | "deprecation", local: Quality, trials: Trial[]) {
  const sufficient = task === "sufficiency";
  function row(label: string, q: Quality) {
    const d = q[task]!;
    // The report stores unrounded rates, with null for a zero denominator.
    const fp = Math.round((d.n - d.positives) * (d.falsePositiveRate ?? 0));
    const missed = d.positives - Math.round(d.positives * (d.recall ?? 0));
    const a = q.abstentions;
    return [
      label, d.n, d.positives, score(d.brier), score(d.ece), score(d.accuracy), fp, missed,
      ...(sufficient ? [a ? a.falseAccepts + "/" + a.n : undefined] : []),
    ];
  }
  return table(
    ["Variant", "n", "Positives", "Brier", "ECE", "Accuracy", "FP", "Missed",
      ...(sufficient ? ["False accepts / abstentions"] : [])],
    [row(sufficient ? "BM25 + always sufficient" : "Never deprecate", local),
      ...trials.map(r => row(name(r), r.quality))],
  );
}

function timing(t?: Trial["onlineLatency"]) {
  if (!t) return "—";
  return [t.n, ...[t.p50Ms, t.p95Ms, t.p99Ms].map(x => x?.toFixed(2) ?? "—")].join(" / ");
}

function costs(r: Trial, plan: LiveReport["plan"]) {
  const stages = r.breakdown;
  const reported = stages.reduce((sum, s) => sum + s.reportedCosts, 0);
  const subtotal = stages.reduce((sum, s) => sum + s.reportedSubtotalUsd, 0);
  function sum(values: (number | null | undefined)[]) {
    if (!values.length || values.some(v => v == null)) return "unknown";
    return usd(values.reduce<number>((n, v) => n + v!, 0));
  }
  const forecast = sum(r.models.map(id => plan.models.find(m => m.id === id)?.estimatedInputUsd));
  const catalog = r.complete ? sum(stages.map(s => s.inputAtCatalogRateUsd)) : "unknown";
  return [
    name(r), reported + "/" + r.samples.length, usd(reported ? subtotal : null),
    usd(r.billedUsd), forecast, catalog, usd(r.usdPerThousandQueries),
  ];
}

function rankings(r: Trial, work?: Workload) {
  const rows = [];
  const fused = r.dimensions && !r.breakdown.some(s => s.phase === "rerank");
  if (work && r.dimensions) {
    for (const field of ["dense", "hybrid"] as const) {
      if (field === "hybrid" && fused) continue;
      const predictions = r.predictions.map(p => ({ scope: p.scope, order: p[field]! }));
      const label = name(r) + (field === "dense" ? " (dense only)" : " (fused)");
      rows.push(retrieval(label, quality(work, predictions, [], false), pairedRanking(work, predictions)));
    }
  }
  rows.push(retrieval(name(r) + (fused ? " (fused, final)" : " (final)"), r.quality, r.pairedVsBM25));
  return rows;
}

export function qualitySections(eligible: Trial[], local: Quality, work?: Workload, heading = "##") {
  const sections: string[] = [];
  const ranked = eligible.filter(r => r.pairedVsBM25);
  if (ranked.length) sections.push(
    heading + " Retrieval",
    "Paired changes vs BM25 include 95% bootstrap intervals where available. Fusion combines BM25 and dense ranks.",
    table(["Variant", "n", "MuSiQue all@4", "Δ [95%]", "n", "LongMemEval recall@2", "Δ [95%]", "n", "Overall nDCG@4", "Δ [95%]"],
      [retrieval("BM25", local), ...ranked.flatMap(r => rankings(r, work))]),
  );
  const classified = eligible.filter(r => r.quality.sufficiency);
  if (classified.length) sections.push(
    heading + " Evidence sufficiency at 0.5",
    decisions("sufficiency", local, classified),
    heading + " Relationship deprecation at 0.5",
    decisions("deprecation", local, classified),
  );
  return sections;
}

export function summaryMarkdown(report: LiveReport, title: string, work?: Workload): string {
  const { args, local, results, plan } = report;
  const eligible = results.filter(r => r.complete && !args.probe);
  const count = (n: number, noun: string, suffix = "s") => n + " " + noun + (n === 1 ? "" : suffix);
  const sections = [
    "# " + title.replace(/[\r\n]+/g, " "),
    [args.tier + " / " + args.split, count(plan.qa, "question"), count(plan.priorClaims, "prior claim"),
      count(plan.repeat, "pass", "es"), report.sent + "/" + count(plan.calls, "request") + " sent",
      args.timeoutMs + " ms timeout", ...(report.halted ? ["halted"] : [])].join(" · "),
    "Input digest `" + report.inputs + "`",
    args.probe ? "Compatibility probe only. Quality excluded." : "Quality includes only complete variants, using the first pass.",
    table(["Variant", "Status", "Native dimensions", "Attempts / planned", "Failed cases", "Failed attempts"],
      results.map(r => [name(r), r.complete ? "Complete" : "Incomplete", r.dimensions,
        r.samples.length + "/" + r.expected, r.failedCases, failures(r)])),
  ];
  sections.push(...qualitySections(eligible, local.quality, work));
  const phases = [...new Set(results.flatMap(r => r.breakdown.map(s => s.phase)))];
  sections.push(
    "## Successful latency in ms",
    "Each cell shows n / p50 / p95 / p99. Online QA excludes indexing and deprecation.",
    table(["Variant", "Online QA", ...phases], [
      ["BM25", timing(local.latency), ...phases.map(() => "—")],
      ...results.map(r => [name(r), timing(r.onlineLatency),
        ...phases.map(phase => timing(r.breakdown.find(s => s.phase === phase)?.latency))]),
    ]),
    "## Cost in USD",
    "Coverage counts reported costs over attempts. Input estimates use planned tokens and metered tokens respectively at catalog rates. Online cost excludes indexing and deprecation.",
    table(["Variant", "Coverage", "Reported subtotal", "Billed total", "Planned input", "Metered input estimate", "Online / 1k QA"],
      results.map(r => costs(r, plan))),
  );
  return sections.join("\n\n") + "\n";
}
