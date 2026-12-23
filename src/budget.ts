export type Budget = "fixed" | "adaptive";
export type Expansion = "underfilled" | "boundary" | "close-scores" | "history-retry";
const cap = 2048;

// These heuristics affect only native shortlists. They cannot change the
// selected revision, permissions, precedence rules or exact read limits.
export function initialPool(mode: Budget, baseline: number, limit: number, subject?: string) {
  if (mode === "fixed") return Math.max(baseline, limit);
  const target = subject ? Math.max(128, 4 * limit) : Math.max(128, 8 * limit, Math.ceil(baseline / 2));
  return Math.max(limit, Math.min(baseline, target));
}

type Signals = {
  mode: Budget;
  baseline: number;
  pool: number;
  limit: number;
  hits: number;
  more: boolean;
  boundary: boolean;
  close: boolean;
};
export function expandPool(s: Signals): { pool: number; reason: Expansion } | undefined {
  if (!s.more || s.pool >= cap) return;
  if (s.hits < s.limit) return { pool: Math.min(cap, s.pool * 2), reason: "underfilled" };
  if (s.mode === "fixed" || (!s.boundary && !s.close)) return;
  const ceiling = Math.min(cap, 2 * Math.max(s.baseline, s.limit));
  if (s.pool >= ceiling) return;
  return {
    pool: Math.min(ceiling, Math.max(s.baseline, s.pool * 2)),
    reason: s.boundary ? "boundary" : "close-scores",
  };
}
