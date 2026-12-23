import type { Workload } from "./corpus";
import { rankingMetrics } from "./metrics";
import { bm25, depth, pairedRanking, quality } from "./ranking";
import type { LiveReport } from "./summary";

type Change = { scope: string; dataset: string; type: string; before: number; after: number };
type DecisionError = { scope: string; abstain: boolean };

function matched<T>(ids: string[], rows: T[], key: (row: T) => string) {
  const wanted = new Set(ids);
  const found = new Map<string, T>();
  for (const row of rows) {
    const id = key(row);
    if (!wanted.has(id)) continue;
    if (found.has(id)) throw new Error("Duplicate prediction");
    found.set(id, row);
  }
  if (found.size !== ids.length) throw new Error("Missing prediction or duplicate workload ID");
  return ids.map((id) => found.get(id)!);
}

function validateOrder(order: number[], n: number) {
  if (
    !Array.isArray(order) ||
    order.length !== n ||
    new Set(order).size !== n ||
    !Array.from(order).every((i) => Number.isInteger(i) && i >= 0 && i < n)
  )
    throw new Error("Invalid ranking");
}

export function review(work: Workload, trial: LiveReport["results"][number]) {
  if (trial.complete !== true || trial.failedCases) throw new Error("Incomplete trial");
  const decision = !!trial.quality.sufficiency || trial.breakdown.some((s) => s.phase === "sufficient" || s.phase === "deprecate");
  if (!decision && trial.updates.some((u) => work.deprecated.has(u.id)))
    throw new Error("Unexpected update decision");
  const predictions = matched(work.qa.map((q) => q.scope), trial.predictions, (p) => p.scope);
  const updates = matched(decision ? work.updates.map((u) => u.id) : [], trial.updates, (u) => u.id);
  const gains: Change[] = [], losses: Change[] = [];
  const falseAcceptances: DecisionError[] = [], falseRejections: DecisionError[] = [];
  const falseRetirements: string[] = [], missedRetirements: string[] = [];

  for (const [index, row] of work.qa.entries()) {
    const { scope, order, dense, hybrid, probability } = predictions[index]!;
    const { dataset, type, relevant, abstain } = work.gold.get(scope)!;
    validateOrder(order, row.documents.length);
    if (trial.dimensions !== undefined || dense !== undefined || hybrid !== undefined) {
      validateOrder(dense!, row.documents.length);
      validateOrder(hybrid!, row.documents.length);
    }
    if (decision !== (probability !== undefined)) throw new Error("Missing or unexpected decision");
    if (decision) {
      const supported = !abstain && relevant.length > 0 && relevant.every((i) => order.slice(0, depth).includes(i));
      const accepted = probability! >= 0.5;
      if (accepted !== supported) (accepted ? falseAcceptances : falseRejections).push({ scope, abstain });
    }
    if (abstain || !relevant.length || (dataset !== "musique" && dataset !== "longmemeval")) continue;
    const score = (order: number[]) =>
      dataset === "musique"
        ? rankingMetrics([{ order, relevant }], 4).allEvidence!
        : rankingMetrics([{ order, relevant }], 2).recall!;
    const before = score(bm25(row));
    const after = score(order);
    if (before !== after) (after > before ? gains : losses).push({ scope, dataset, type, before, after });
  }
  for (const { id, probability } of updates) {
    const retired = probability >= 0.5;
    if (retired !== work.deprecated.get(id)) (retired ? falseRetirements : missedRetirements).push(id);
  }
  return {
    quality: quality(work, predictions, updates, decision),
    pairedVsBM25: pairedRanking(work, predictions),
    gains, losses, falseAcceptances, falseRejections, falseRetirements, missedRetirements,
  };
}
