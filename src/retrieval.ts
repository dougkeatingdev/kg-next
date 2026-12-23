import type { Surreal } from "surrealdb";
import { check } from "./contracts";
import { surfaces, type SearchIndexes } from "./indexes";
import { head } from "./publication";
import { normalize, rank } from "./search";
import { members } from "./identity";
import { reconcile, type Projection } from "./reconcile";
import { expandPool, initialPool, type Budget, type Expansion } from "./budget";

export type Plan = "exact" | "history" | "dual";
export type Retrieval = {
  requested: Plan;
  used: "exact" | "hnsw" | "diskann" | "lexical";
  fallback?: string;
  prefixDimensions?: number;
  denseCandidates?: number;
  lexicalCandidates?: number;
  passes?: number;
  budget?: Budget;
  route?: "small-subject";
  initialPool?: number;
  pool?: number;
  expansions?: Expansion[];
  reconciled?: number;
  expandedSlots?: number;
  identityWindows?: number;
};
export type IndexedRequest = {
  query: string;
  k: number;
  from: number;
  to: number;
  scopes: string[];
  subject?: string;
  subjects?: string[];
  identifiers?: string[];
  predicate?: string;
  limit: number;
  throughout: boolean;
  plan: "dual" | "history";
  semantic: "auto" | "off" | "strict";
  candidates: number;
  budget?: Budget;
};

type Candidate = { slot: string; uid: string; score: number };
type Batch = {
  slots: Set<string>;
  lexicalScores: Map<string, number>;
  semanticScores: Map<string, number>;
  more: boolean;
  boundary: Set<string>;
  denseFull: boolean;
};
type Hint = { sql: string; params: Record<string, unknown> };

function selector(q: IndexedRequest) {
  return [
    "kf <= $k",
    "kt > $k",
    "vf < $to",
    "vt > $from",
    ...(q.subject ? [q.subjects ? "subj IN $subjects" : "subj = $subject"] : []),
    ...(q.predicate ? ["pred = $predicate"] : []),
  ].join(" AND ");
}

// Construct only trusted table names and validated integer KNN parameters.
// Every data value, including the query terms, is bound through the SDK.
export function denseSql(table: string, q: IndexedRequest, pool: number) {
  check(
    /^kg_(history|live)_[a-f0-9]{32}$/.test(table) && Number.isSafeInteger(pool) && pool > 0 && pool <= 2048,
    "Invalid vector plan",
  );
  return `SELECT uid, slot, vector::distance::knn() AS distance,
    vector::similarity::cosine(job.embedding,$full) AS score
    FROM ${table} WHERE vec <|${pool},${Math.max(256, pool)}|> $prefix AND ${selector(q)}
    ORDER BY distance LIMIT ${pool}`;
}
function exactSql(table: string, q: IndexedRequest) {
  const endpoints = q.identifiers
    ? "subj IN $identifiers OR obj IN $identifiers"
    : "subj = $query OR obj = $query";
  return `SELECT uid, slot FROM ${table} WHERE (${endpoints} OR fact = $query OR uid = $query)
    AND ${selector(q)} LIMIT 2049`;
}

function lexicalSql(table: string, q: IndexedRequest, terms: string[], limit: number): Hint {
  const params: Record<string, unknown> = {};
  const match = terms.map((term, i) => {
    params["term" + i] = term;
    return `rendering @${i}@ $term${i}`;
  });
  const score = terms.map((_, i) => `(search::score(${i}) ?? 0)`).join(" + ");
  return {
    sql: `SELECT uid,slot,${score} AS score FROM ${table}
    WHERE (${match.join(" OR ")}) AND ${selector(q)} ORDER BY score DESC LIMIT ${limit}`,
    params,
  };
}

async function coverage(db: Surreal, scopes: string[], q: IndexedRequest, generation: string) {
  const totals = { ready: 0, pending: 0, zero: 0 };
  if (scopes.length && q.semantic !== "off") {
    // Existence probes stop at the first match. Avoid counting every eligible
    // row when the only question is whether a state occurs in this view.
    // A worker may transition pending to ready between statements. Probe
    // pending first so a strict read can never miss both states.
    const states = ["pending", "ready", "zero"] as const;
    const statements = scopes.flatMap((domain) =>
      states.map(
        (state) =>
          `SELECT VALUE state FROM ${surfaces(domain, generation).text} WHERE state = '${state}' AND ${selector(q)} LIMIT 1;`,
      ),
    );
    const results = await db.query<Array<Array<keyof typeof totals>>>(statements.join("\n"), q);
    for (const [state] of results) if (state) totals[state]++;
  }
  const filled = totals.ready + totals.zero;
  const state =
    q.semantic === "off" ? "not-requested" : !totals.pending ? "complete" : filled ? "partial" : "none";
  return { ...totals, state };
}

async function discover(
  db: Surreal,
  scopes: string[],
  q: IndexedRequest,
  generation: string,
  live: boolean,
  pool: number,
  terms: string[],
  prefix?: number[],
  full?: number[],
): Promise<Batch> {
  const batch: Batch = {
    slots: new Set(),
    lexicalScores: new Map(),
    semanticScores: new Map(),
    more: false,
    boundary: new Set(),
    denseFull: false,
  };
  const lexicalLimit = Math.max(100, Math.ceil(pool * 0.625), q.limit);
  for (const domain of scopes) {
    const tables = surfaces(domain, generation);
    const lexical = terms.length ? lexicalSql(tables.text, q, terms, lexicalLimit) : undefined;
    const statements = [
      exactSql(tables.text, q),
      lexical?.sql ?? "RETURN []",
      prefix ? denseSql(live ? tables.live : tables.history, q, pool) : "RETURN []",
    ];
    const [exact, text, dense] = await db.query<[Candidate[], Candidate[], Candidate[]]>(
      statements.join(";\n"),
      { ...q, ...lexical?.params, prefix, full },
    );
    check(exact.length <= 2048, "Too many exact matches. Narrow the subject or predicate.", 413);
    for (const row of exact) batch.slots.add(row.slot);
    for (const row of text) {
      batch.slots.add(row.slot);
      if (row.score > 0) batch.lexicalScores.set(row.uid, row.score);
    }
    for (const row of dense) {
      if (!Number.isFinite(row.score)) throw new Error("Invalid full vector in native shortlist");
      batch.slots.add(row.slot);
      batch.semanticScores.set(row.uid, row.score);
    }
    if (dense.length >= pool) {
      batch.denseFull = true;
      for (const row of dense.slice(Math.floor(pool * 0.75))) batch.boundary.add(row.uid);
    }
    batch.more ||= text.length >= lexicalLimit || dense.length >= pool;
  }
  return batch;
}

// Every discovered slot is reconciled completely, including off-list values,
// retractions, disjoint surviving intervals and all permitted scopes.
async function resolve(db: Surreal, q: IndexedRequest, batch: Batch, projection?: Projection) {
  const { segments, reconciled, expandedSlots } = await reconcile(db, batch.slots, q, projection);
  const all = rank(segments, {
    query: q.query,
    from: q.from,
    to: q.to,
    limit: 25_000,
    throughout: q.throughout,
    lexicalScores: batch.lexicalScores,
    semanticScores: batch.semanticScores,
  });
  return { segments, all, reconciled, expandedSlots };
}

function signals(batch: Batch, all: ReturnType<typeof rank>, limit: number) {
  const top = all.hits.slice(0, limit);
  // Full-vector winners near the prefix cutoff are a reason to widen.
  const boundary = top.some(
    (hit) => !hit.exact && hit.segments.some((s) => batch.boundary.has(s.version.id)),
  );
  const scores: number[] = [];
  for (const hit of all.hits) {
    if (!hit.denseRank || hit.denseRank > limit + 1) continue;
    let best = -Infinity;
    for (const s of hit.segments) best = Math.max(best, batch.semanticScores.get(s.version.id) ?? -Infinity);
    scores[hit.denseRank - 1] = best;
  }
  // Two leaders can be close even when the prefix found every relevant
  // result. Widen only if a late candidate can challenge the cutoff.
  const cutoff = scores[limit - 1];
  const close =
    cutoff !== undefined &&
    all.hits.some(
      (hit) =>
        hit.denseRank !== undefined &&
        hit.denseRank > limit &&
        hit.segments.some(
          (s) =>
            batch.boundary.has(s.version.id) &&
            (batch.semanticScores.get(s.version.id) ?? -Infinity) >= cutoff - 0.002,
        ),
    );
  return { boundary, close };
}

export async function indexedQuery(
  db: Surreal,
  indexes: SearchIndexes,
  encode: () => Promise<number[] | undefined>,
  q: IndexedRequest,
  projection?: Projection,
) {
  if (projection) {
    const { windows } = projection;
    // A projected fact digest does not exist on the immutable index rows.
    if (/^[a-f0-9]{64}$/.test(q.query)) return { fallback: "projected-fact-id" } as const;
    const subjects = q.subject ? members(windows, q.subject) : [];
    const identifiers = members(
      windows.filter((w) => w.canonical(q.query) === q.query),
      q.query,
    );
    q = {
      ...q,
      subjects: subjects.length > 1 ? subjects : undefined,
      identifiers: identifiers.length > 1 ? identifiers : undefined,
    };
  }
  const scopes = [...new Set(q.scopes)].filter((s) => indexes.has(s));
  const stats = await coverage(db, scopes, q, indexes.generation);
  // Zero-prefix vectors cannot enter a cosine index. A partial multi-domain
  // slice may include pending losers. Use exact reconciliation in either case.
  if (stats.zero || (stats.pending && (scopes.length > 1 || projection) && q.semantic === "strict"))
    return { fallback: stats.zero ? "zero-prefix" : "check-visible-coverage" } as const;
  check(q.semantic !== "strict" || !stats.pending, "Embedding coverage incomplete for this view", 503);
  const full = stats.ready ? await encode() : undefined;
  check(q.semantic !== "strict" || !stats.ready || full, "Query encoder unavailable", 503);
  const short = full?.slice(0, indexes.width);
  if (short && !short.some((v) => v !== 0)) return { fallback: "zero-query-prefix" } as const;
  const prefix = short ? normalize(short) : undefined;
  const words = [...new Set(q.query.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [])];
  const terms = words.slice(0, 16);
  let live = Boolean(prefix && q.plan === "dual" && (await head(db)).k === q.k);
  const budget = q.budget ?? "fixed";
  const start = initialPool(budget, q.candidates, q.limit, q.subject);
  let pool = start;
  const expansions: Expansion[] = [];
  let reconciled = 0;
  let passes = 0;
  for (;;) {
    passes++;
    const batch = await discover(db, scopes, q, indexes.generation, live, pool, terms, prefix, full);
    // The current surface is disposable. If the head advanced during any
    // branch, repeat on complete history at the original K using the same embedding.
    if (live && (await head(db)).k !== q.k) {
      live = false;
      expansions.push("history-retry");
      continue;
    }
    if (prefix && stats.ready && !batch.semanticScores.size)
      return { fallback: "empty-vector-index" } as const;
    const result = await resolve(db, q, batch, projection);
    reconciled += result.reconciled;
    const next = expandPool({
      mode: budget,
      baseline: q.candidates,
      pool,
      limit: q.limit,
      hits: result.all.hits.length,
      more: batch.more,
      ...(budget === "adaptive" && batch.denseFull
        ? signals(batch, result.all, q.limit)
        : { boundary: false, close: false }),
    });
    if (next) {
      pool = next.pool;
      expansions.push(next.reason);
      continue;
    }
    const retrieval: Retrieval = {
      requested: q.plan,
      used: prefix ? (live ? "hnsw" : "diskann") : "lexical",
      prefixDimensions: prefix?.length,
      denseCandidates: batch.semanticScores.size,
      lexicalCandidates: batch.lexicalScores.size,
      passes,
      budget,
      initialPool: start,
      pool,
      expansions,
      reconciled,
      expandedSlots: result.expandedSlots,
      identityWindows: projection?.windows.length ?? 0,
    };
    if (!prefix && q.semantic !== "off" && stats.ready) retrieval.fallback = "encoder-unavailable";
    return {
      ...result,
      retrieval,
      coverage: stats.state,
      semanticUsed: Boolean(prefix),
      approximate: Boolean(prefix) || batch.more || words.length > terms.length,
      partial: batch.more || words.length > terms.length,
    };
  }
}
