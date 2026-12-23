import type { Segment, IdentityProof } from "./types";

type Scores = Map<string, number>;

// Scale first so finite components at either end of the floating-point range
// cannot overflow or underflow while computing a norm.
export function normalize(values: number[]) {
  let scale = 0;
  for (const v of values) scale = Math.max(scale, Math.abs(v));
  if (!scale || !Number.isFinite(scale)) throw new Error("Invalid vector or zero norm");
  const norm = Math.sqrt(values.reduce((sum, v) => sum + (v / scale) ** 2, 0));
  return values.map((v) => v / scale / norm);
}

function cosine(unitQuery: number[], vector: number[]) {
  const unit = normalize(vector.length === unitQuery.length ? vector : vector.slice(0, unitQuery.length));
  const score = unit.reduce((sum, v, i) => sum + v * unitQuery[i]!, 0);
  return Math.max(-1, Math.min(1, score));
}

function denseScores(vectors: Map<string, number[][]>, query: number[], prefix: number, pool: number) {
  const full = normalize(query);
  let candidates = [...vectors.keys()];
  // A valid full vector may have an all-zero prefix. Fall back to full
  // comparison instead of dropping it or assigning a fictitious cosine.
  const hasPrefix = (v: number[]) => v.some((n, i) => i < prefix && n !== 0);
  const approximate =
    prefix > 0 &&
    prefix < full.length &&
    candidates.length > pool &&
    hasPrefix(query) &&
    candidates.every((id) => vectors.get(id)!.every(hasPrefix));
  if (approximate) {
    const coarse: Scores = new Map();
    const short = normalize(query.slice(0, prefix));
    for (const [id, variants] of vectors) {
      for (const vector of variants) best(coarse, id, cosine(short, vector));
    }
    candidates = ordered(coarse).slice(0, pool);
  }
  const scores: Scores = new Map();
  for (const id of candidates) {
    for (const vector of vectors.get(id)!) best(scores, id, cosine(full, vector));
  }
  return { scores, approximate };
}

function best(scores: Scores, key: string, score: number) {
  if (score > (scores.get(key) ?? -Infinity)) scores.set(key, score);
}

function ordered(scores: Scores) {
  return [...scores.keys()].sort((a, b) => scores.get(b)! - scores.get(a)! || (a < b ? -1 : a > b ? 1 : 0));
}

function tokens(text: string): string[] {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  );
}

// Each corpus contains one document per semantic fact, even across corrections.
function bm25(documents: Map<string, Set<string>>, query: Set<string>) {
  const rows = [];
  const df = new Map<string, number>();
  let total = 0;
  for (const [key, renderings] of documents) {
    const words = tokens([...renderings].join(" "));
    const tf = new Map<string, number>();
    for (const word of words) {
      if (query.has(word)) tf.set(word, 1 + (tf.get(word) ?? 0));
    }
    for (const word of tf.keys()) df.set(word, 1 + (df.get(word) ?? 0));
    rows.push({ key, tf, length: words.length });
    total += words.length;
  }
  const scores: Scores = new Map();
  const avg = total / documents.size;
  for (const { key, tf, length } of rows) {
    let score = 0;
    for (const [word, count] of tf) {
      const idf = Math.log((documents.size + 1) / (df.get(word)! + 0.5));
      score += (idf * (count * 2.2)) / (count + 1.2 * (0.25 + (0.75 * length) / avg));
    }
    if (score > 0) scores.set(key, score);
  }
  return scores;
}

// Standalone passage benchmark, using the same analyzer and BM25 weights as
// exact retrieval. The caller decides how to handle zero-match candidates.
export function lexicalScores(question: string, documents: string[]) {
  const scores = bm25(
    new Map(documents.map((text, i) => [String(i), new Set([text])])),
    new Set(tokens(question)),
  );
  return documents.map((_, i) => scores.get(String(i)) ?? 0);
}

type RankOptions = {
  query: string;
  limit: number;
  from: number;
  to: number;
  throughout?: boolean;
  // External scores use version IDs. A supplied empty map means no matches.
  lexicalScores?: Scores;
  semanticScores?: Scores;
  vectors?: Map<string, number[]>;
  queryVector?: number[];
  prefix?: number;
  candidates?: number;
};

function covers(proofs: Segment[], from: number, to: number) {
  let cursor = from;
  for (const proof of proofs) {
    if (proof.disputed) continue;
    if (proof.from > cursor) break;
    cursor = Math.max(cursor, proof.to);
    if (cursor >= to) return true;
  }
  return false;
}

function matches(segment: Segment, query: string) {
  const { id, fact, subject, value } = segment.version;
  const original = segment.version.identity;
  if (
    original &&
    (query === original.originalSubject ||
      ("entity" in original.originalValue && query === original.originalValue.entity))
  )
    return true;
  return query === id || query === fact || query === subject || ("entity" in value && query === value.entity);
}

function ranks(scores: Scores) {
  return new Map(ordered(scores).map((id, index) => [id, index + 1]));
}

/** Input has already been authorized and reconciled at one knowledge revision. */
export function rank(segments: Segment[], options: RankOptions) {
  const { from, to, throughout, vectors, queryVector, prefix = 0, candidates = 160 } = options;
  const query = options.query.trim();
  const { lexicalScores, semanticScores } = options;
  const words = lexicalScores ? undefined : new Set(tokens(query));
  const facts = new Map<string, Segment[]>();
  for (const segment of segments) {
    const start = Math.max(from, segment.from);
    const end = Math.min(to, segment.to);
    if (start >= end) continue;
    const key = segment.version.fact;
    if (!facts.has(key)) facts.set(key, []);
    facts.get(key)!.push({ ...segment, from: start, to: end });
  }

  const corpora = new Map<string, Map<string, Set<string>>>();
  const byScope = new Map<string, Scores>();
  const semantic: Scores = new Map();
  const ready = new Map<string, number[][]>();
  const exact = new Set<string>();
  for (const [fact, proofs] of facts) {
    proofs.sort((a, b) => a.from - b.from || a.to - b.to);
    if (throughout && !covers(proofs, from, to)) {
      facts.delete(fact);
      continue;
    }
    const seen = new Set<string>();
    for (const proof of proofs) {
      const { scope, id } = proof.version;
      if (seen.has(id)) continue;
      seen.add(id);
      if (query && matches(proof, query)) exact.add(fact);
      // Join scores only through proofs that survived reconciliation and date
      // filtering. A slot match alone cannot transfer a superseded row's vote.
      const lexicalScore = lexicalScores?.get(id);
      if (lexicalScore !== undefined) {
        if (!byScope.has(scope)) byScope.set(scope, new Map());
        best(byScope.get(scope)!, fact, lexicalScore);
      } else if (words?.size) {
        if (!corpora.has(scope)) corpora.set(scope, new Map());
        const corpus = corpora.get(scope)!;
        if (!corpus.has(fact)) corpus.set(fact, new Set());
        corpus.get(fact)!.add(proof.version.text);
      }
      if (semanticScores) {
        const score = semanticScores.get(id);
        if (score !== undefined) best(semantic, fact, score);
      } else if (queryVector) {
        const vector = vectors?.get(id);
        if (!vector) continue;
        if (queryVector.length !== vector.length) throw new Error("Embedding dimension mismatch");
        if (!ready.has(fact)) ready.set(fact, []);
        ready.get(fact)!.push(vector);
      }
    }
  }

  // BM25 magnitudes are corpus-specific. Retain the best ordinal across scopes.
  const lexical: Scores = new Map();
  if (words?.size) {
    for (const [scope, corpus] of corpora) byScope.set(scope, bm25(corpus, words));
  }
  for (const scopeScores of byScope.values()) {
    for (const [fact, position] of ranks(scopeScores)) {
      lexical.set(fact, Math.min(position, lexical.get(fact) ?? Infinity));
    }
  }
  const { scores, approximate } =
    queryVector && !semanticScores
      ? denseScores(ready, queryVector, prefix, candidates)
      : { scores: semantic, approximate: false };
  const dense = ranks(scores);
  const searching = query || queryVector || lexicalScores || semanticScores;
  const hits = [];
  for (const [fact, proofs] of facts) {
    const lexicalRank = lexical.get(fact);
    const denseRank = dense.get(fact);
    if (searching && !exact.has(fact) && !lexicalRank && !denseRank) continue;
    const score = (lexicalRank ? 1 / (60 + lexicalRank) : 0) + (denseRank ? 1 / (60 + denseRank) : 0);
    hits.push({ fact, score, exact: exact.has(fact), lexicalRank, denseRank, segments: proofs });
  }
  hits.sort(
    (a, b) =>
      Number(b.exact) - Number(a.exact) ||
      b.score - a.score ||
      (a.fact < b.fact ? -1 : a.fact > b.fact ? 1 : 0),
  );
  return { hits: hits.slice(0, options.limit), approximate, truncated: hits.length > options.limit };
}

type PathOptions = {
  start: string;
  end?: string;
  steps: { predicate: string; direction: "out" | "in" }[];
  from: number;
  to: number;
  limit: number;
  budget?: number;
  progress?: { visited: number };
  onDispute?: (segment: Segment, prefix: Segment[]) => void;
};

export type Path = {
  nodes: string[];
  edges: Segment[];
  from: number;
  to: number;
  identity?: IdentityProof[];
};

/** Drive the same temporal walk from in-memory fixtures or indexed DB frontiers. */
export function* traverse(
  options: PathOptions,
): Generator<
  { nodes: string[]; step: PathOptions["steps"][number]; remaining: number },
  { paths: Path[]; partial: boolean },
  Segment[]
> {
  const { steps, start, end, from, to, limit, budget = 200 } = options;
  const results: Path[] = [];
  // Keep each proof chain independent. Two arrivals at a node can have
  // different surviving intervals, even at the same depth.
  let frontier: Path[] = [{ nodes: [start], edges: [], from, to }];
  const progress = options.progress ?? { visited: 0 };
  for (const [depth, step] of steps.entries()) {
    if (progress.visited >= budget) return { paths: results, partial: true };
    const nodes = [...new Set(frontier.map((path) => path.nodes.at(-1)!))];
    const segments = yield { nodes, step, remaining: budget - progress.visited };
    const index = new Map<string, { edge: Segment; target: string }[]>();
    for (const edge of segments) {
      const { predicate, subject, value, negative, action } = edge.version;
      if (
        predicate !== step.predicate ||
        (edge.disputed ? !options.onDispute : negative) ||
        action === "retract" ||
        !("entity" in value)
      )
        continue;
      const node = step.direction === "out" ? subject : value.entity;
      const target = step.direction === "out" ? value.entity : subject;
      if (!index.has(node)) index.set(node, []);
      index.get(node)!.push({ edge, target });
    }
    const next: Path[] = [];
    const last = depth + 1 === steps.length;
    for (const path of frontier) {
      const key = path.nodes.at(-1)!;
      for (const { edge, target } of index.get(key) ?? []) {
        if (edge.disputed) {
          const left = Math.max(path.from, edge.from),
            right = Math.min(path.to, edge.to);
          if (++progress.visited > budget) return { paths: results, partial: true };
          if (left < right && (!last || end === undefined || end === target))
            options.onDispute?.({ ...edge, from: left, to: right }, path.edges);
          continue;
        }
        if (++progress.visited > budget) return { paths: results, partial: true };
        if (last && end !== undefined && end !== target) continue;
        if (path.edges.some((e) => e.version.id === edge.version.id)) continue;
        const left = Math.max(path.from, edge.from);
        const right = Math.min(path.to, edge.to);
        if (left >= right) continue;
        if (last && results.length >= limit) return { paths: results, partial: true };
        const extended = {
          nodes: [...path.nodes, target],
          edges: [...path.edges, edge],
          from: left,
          to: right,
        };
        if (last) results.push(extended);
        else next.push(extended);
      }
    }
    frontier = next;
    if (!frontier.length) break;
  }
  return { paths: results, partial: false };
}

export function paths(segments: Segment[], options: PathOptions) {
  const walk = traverse(options);
  let turn = walk.next();
  while (!turn.done) turn = walk.next(segments);
  return turn.value;
}
