import type { Surreal } from "surrealdb";
import {
  check,
  digest,
  governanceSchema,
  vocabulary,
  type Catalog,
  type Evaluation,
  type interpret,
  type exploreSchema,
} from "./contracts";
import { record } from "./database";
import { suggest, type Term } from "./alignment";
import { precisionLower } from "./precision";
import type { z } from "zod";

type Raw = ReturnType<typeof interpret>["observations"][number];
export type Proposal = Raw & { k: number; received: number };
export type Label = { uid: string; correct: boolean; mapping: string };
type Projection = { k: number; body: string };
const normalize = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const byTime = (a: Proposal, b: Proposal) => a.k - b.k || a.uid.localeCompare(b.uid);

// Keep entire knowledge revisions together at the train/holdout boundary.
// Legacy observations predate indexed term and source metadata.
export async function proposals(db: Surreal, scope: string, k: number, catalog: Catalog, predicate?: string) {
  const lookup = vocabulary(catalog);
  const mapped = new Set(catalog.crosswalks?.map((m) => m.predicate));
  if (predicate && (lookup.has(predicate) || mapped.has(predicate))) return [];
  const [stored] = await db.query<[Projection[]]>(
    `SELECT k,body FROM kg_observation WHERE domain=$scope AND disposition='provisional' AND k <= $k
      ${predicate ? "AND (term=$predicate OR term=NONE)" : ""} ORDER BY k ASC LIMIT 10001`,
    { scope, k, predicate },
  );
  check(stored.length <= 10_000, "Too many proposals. Narrow discovery to one predicate.", 413);
  const rows: Proposal[] = [];
  const legacy = new Map<string, { sourceId: string; fingerprint: string }>();
  for (const item of stored) {
    const o: Raw = JSON.parse(item.body);
    if (
      o.replayOf ||
      mapped.has(o.claim.predicate) ||
      lookup.has(o.claim.predicate) ||
      (predicate && o.claim.predicate !== predicate)
    )
      continue;
    if (!o.sourceId || !o.fingerprint) {
      if (!legacy.has(o.sourceKey)) {
        const [src] = await db.query<[{ body: string; fingerprint: string }]>(
          "SELECT body,fingerprint FROM ONLY $rid",
          { rid: record("source", o.sourceKey) },
        );
        check(src, "Original source unavailable", 409);
        legacy.set(o.sourceKey, { sourceId: JSON.parse(src.body).id, fingerprint: src.fingerprint });
      }
      Object.assign(o, legacy.get(o.sourceKey));
    }
    rows.push({ ...o, k: item.k, received: 0 });
  }
  if (!rows.length) return rows;
  const [times] = await db.query<[{ k: number; arrived?: number }[]]>(
    "SELECT k, arrived FROM kg_ledger WHERE k IN $keys",
    { keys: [...new Set(rows.map((r) => r.k))] },
  );
  const clock = new Map(times.map((t) => [t.k, t.arrived]));
  // Older ledgers only stored an uncertainty interval. Use the confirmed
  // upper bound so clock uncertainty cannot shorten a policy cooldown.
  const missing = times.filter((t) => t.arrived === undefined).map((t) => record("confirmed", t.k));
  if (missing.length) {
    const [confirmed] = await db.query<[{ k: number; latest: number }[]]>(
      "SELECT record::id(id) AS k, latest FROM $keys",
      { keys: missing },
    );
    for (const item of confirmed) clock.set(item.k, item.latest);
  }
  for (const o of rows) {
    const time = clock.get(o.k);
    check(time !== undefined, "Missing arrival time for proposal", 409);
    o.received = time;
  }
  return rows.sort(byTime);
}

export function explore(rows: Proposal[], q: z.infer<typeof exploreSchema>) {
  const at = q.at && Date.parse(q.at);
  const words = q.query?.toLowerCase().split(/\s+/) ?? [];
  const matches = rows.filter(({ claim: c, quote }) => {
    if (q.subject && q.subject !== c.subject) return false;
    if (
      typeof at === "number" &&
      (Date.parse(c.validFrom) >= at + (q.at!.length === 10 ? 86_400_000 : 1) ||
        (c.validTo && Date.parse(c.validTo) <= at))
    )
      return false;
    const text = [c.subject, c.predicate, "entity" in c.value ? c.value.entity : c.value.scalar, quote]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const end = q.offset + q.limit;
  return {
    provisional: true,
    total: matches.length,
    observations: matches.slice(q.offset, end),
    nextOffset: end < matches.length ? end : undefined,
  };
}

// One immutable source identity and one distinct text per independent unit.
// Renaming a feed, publishing another revision or retrying cannot add a vote.
function independent(rows: Proposal[]) {
  const ids = new Set<string>(),
    texts = new Set<string>(),
    accepted = new Set<string>();
  const observations: Proposal[] = [];
  const claims = new Set<string>();
  for (const row of rows) {
    const { sourceId, fingerprint, sourceKey, claim } = row;
    if (!accepted.has(sourceKey)) {
      const seen = ids.has(sourceId) || texts.has(fingerprint);
      ids.add(sourceId);
      texts.add(fingerprint);
      if (seen) continue;
      accepted.add(sourceKey);
    }
    const key = digest([sourceKey, claim]);
    if (!claims.has(key)) observations.push(row);
    claims.add(key);
  }
  return observations;
}

function distinctEvidence(rows: Proposal[]) {
  const seen = new Set<string>();
  return rows.filter((o) => {
    const key = digest([o.fingerprint, o.claim]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function groupTerms(rows: Proposal[]) {
  return Map.groupBy(rows, (r) => r.claim.predicate);
}

export function termFor(rows: Proposal[]): Term {
  const first = rows[0]!;
  return {
    predicate: first.claim.predicate,
    kind: first.kind as Term["kind"],
    unit: first.claim.qualifiers.unit,
    examples: [...new Set(rows.map((r) => r.quote))].slice(0, 3).map((s) => s.slice(0, 512)),
  };
}

export function candidateMapping(rows: Proposal[]) {
  const first = rows[0]!;
  return digest([
    "optional-set-v1",
    first.scope,
    first.claim.predicate,
    first.kind,
    first.claim.qualifiers.unit,
  ]);
}

export async function labelsFor(db: Surreal, groups: Map<string, Proposal[]>, k: number) {
  const keys = [...groups.values()].map(candidateMapping);
  if (!keys.length) return new Map<string, Label[]>();
  const [labels] = await db.query<[Label[]]>(
    "SELECT mapping,uid,correct FROM kg_label WHERE mapping IN $keys AND k <= $k",
    { keys, k },
  );
  return Map.groupBy(labels, (l) => l.mapping);
}

export function analyze(
  rows: Proposal[],
  catalog: Catalog,
  prior: Label[],
  now: number,
  labels: Evaluation["labels"] = [],
) {
  const policy = catalog.governance ?? governanceSchema.parse({});
  const { scope } = rows[0]!;
  const term = termFor(rows);
  const { predicate, kind, unit } = term;
  const mapping = candidateMapping(rows);
  const independentRows = independent(rows);
  const families = new Set<string>(),
    subjects = new Set<string>(),
    windows = new Set<number>();
  const values = new Map<string, Set<string>>();
  let cutoff: Proposal | undefined;
  for (const row of independentRows) {
    const { subject, value } = row.claim;
    if (!values.has(subject)) values.set(subject, new Set());
    values.get(subject)!.add(JSON.stringify(value));
    if (cutoff && row.k > cutoff.k) continue;
    families.add(row.family.normalize("NFKC").trim().toLowerCase());
    subjects.add(subject);
    windows.add(policy.window === "day" ? Math.floor(row.received / 86_400_000) : row.k);
    if (
      !cutoff &&
      families.size >= policy.minFamilies &&
      subjects.size >= policy.minSubjects &&
      windows.size >= policy.minWindows
    )
      cutoff = row;
  }
  // Deterministic sample chosen before the reviewer submits any outcomes.
  // The denominator includes every reviewed document, even negative labels.
  const sample = cutoff
    ? [
        ...Map.groupBy(
          independentRows.filter((o) => o.k > cutoff!.k),
          (o) => o.sourceKey,
        ).values(),
      ]
        .slice(0, 250)
        .map((group) => group[0]!)
    : [];
  const allowed = new Set(sample.map((s) => s.uid));
  const decisions = new Map(prior.map((l) => [l.uid, l.correct]));
  const additions: Label[] = [];
  for (const { observation: uid, correct } of labels) {
    check(allowed.has(uid), "Label must identify a held-out observation for this candidate", 409);
    check(!decisions.has(uid), "This observation has already been labeled", 409);
    decisions.set(uid, correct);
    additions.push({ mapping, uid, correct });
  }
  const holdout = sample.map(({ uid, sourceId, family, quote, claim, k }) => ({
    observation: uid,
    sourceId,
    family,
    quote,
    claim,
    k,
    correct: decisions.get(uid),
  }));
  const labeled = holdout.filter((h) => h.correct !== undefined).length;
  const correct = holdout.filter((h) => h.correct === true).length;
  const lowerBound = precisionLower(correct, labeled);
  const blockers: string[] = [];
  const support = cutoff ? independentRows.filter((r) => r.k <= cutoff!.k) : independentRows;
  const alternatives = suggest(termFor(support), catalog);
  const kinds = [...new Set(rows.map((o) => o.kind))];
  const units = [...new Set(rows.map((o) => o.claim.qualifiers.unit ?? null))];
  const normalized = normalize(predicate);
  const reserved = [
    "id",
    "identifier",
    "type",
    "isa",
    "sameas",
    "identity",
    "memberof",
    "subclassof",
    "alias",
    "access",
    "permission",
    "role",
    "authority",
  ];
  if (catalog.mode === "fixed") blockers.push("fixed-catalog");
  if (scope !== "public") blockers.push("owner-review-for-private-scope");
  if (
    !normalized ||
    reserved.includes(normalized) ||
    policy.protected.some((name) => normalize(name) === normalized)
  )
    blockers.push("protected-term");
  if (catalog.predicates.length >= 2000) blockers.push("catalog-capacity");
  if (kinds.length !== 1) blockers.push("mixed-kinds");
  if (units.length !== 1 || (unit && kind !== "number")) blockers.push("incompatible-units");
  if (rows.some((o) => o.claim.action !== "assert" || o.claim.negative))
    blockers.push("review-correction-or-negation");
  if (
    alternatives.some((a) => a.score >= 0.65) ||
    catalog.predicates.some((p) => [p.id, ...p.aliases].some((n) => normalize(n) === normalized))
  )
    blockers.push("possible-existing-meaning");
  if (families.size < policy.minFamilies) blockers.push("insufficient-families");
  if (subjects.size < policy.minSubjects) blockers.push("insufficient-subjects");
  if (windows.size < policy.minWindows) blockers.push("insufficient-windows");
  const readyForEvaluation = blockers.length === 0;
  const eligibleAt = cutoff && cutoff.received + policy.cooldownMs;
  if (eligibleAt !== undefined && now < eligibleAt) blockers.push("cooldown");
  if (!labeled) blockers.push("missing-labels");
  if (labeled < sample.length) blockers.push("incomplete-sample");
  // A later release can tighten support requirements. Never let it silently
  // move a previously audited miss into training and raise precision.
  if (prior.some((l) => !allowed.has(l.uid))) blockers.push("holdout-changed");
  if (lowerBound < policy.minPrecision) blockers.push("precision-below-threshold");
  if (!policy.automatic) blockers.push("shadow-only");
  const rejected = new Set(rows.filter((r) => decisions.get(r.uid) === false).map((r) => r.fingerprint));
  const replay = distinctEvidence(rows.filter((o) => !rejected.has(o.fingerprint)));
  if (replay.length > 1000) blockers.push("manual-bulk-replay-required");
  const definition = { id: predicate, kind, unit, cardinality: "set" as const, aliases: [], description: "" };
  const summary = {
    scope,
    predicate,
    kind,
    unit,
    kinds,
    units,
    observations: rows.length,
    independentDocuments: new Set(independentRows.map((r) => r.sourceKey)).size,
    families: families.size,
    subjects: subjects.size,
    windows: windows.size,
    cutoff: cutoff?.k,
    eligibleAt,
    multiValuedSubjects: [...values.values()].filter((v) => v.size > 1).length,
    proposed:
      kinds.length === 1 && units.length === 1 && (!unit || kind === "number") ? definition : undefined,
    readyForEvaluation,
    labeled,
    correct,
    lowerBound,
    precision: labeled ? correct / labeled : null,
    requiredPrecision: policy.minPrecision,
    sampleSize: sample.length,
    replayable: replay.length,
    blockers,
  };
  return {
    summary,
    definition,
    additions,
    replay,
    mapping,
    holdout,
    alternatives,
    examples: termFor(support).examples,
  };
}

// Measure new inputs separately from historical replay. Conformance is a
// signal for review and cannot estimate semantic precision without labels.
export async function monitor(
  db: Surreal,
  scope: string,
  predicate: string,
  k: number,
  release: { catalog: Catalog; k: number },
) {
  const definition = vocabulary(release.catalog).get(predicate);
  check(definition, "Unknown catalog predicate", 404);
  const names = [definition.id, ...definition.aliases];
  const [stored] = await db.query<[Projection[]]>(
    `SELECT k,body FROM kg_observation WHERE domain=$scope AND k>=$start AND k<=$k
      AND (term IN $names OR term=NONE) ORDER BY k DESC LIMIT 10001`,
    { scope, k, names, start: release.k },
  );
  const records = stored
    .slice(0, 10_000)
    .map(({ body }) => JSON.parse(body) as Raw)
    .filter((o) => names.includes(o.claim.predicate));
  const arrivals = records.filter((o) => !o.replayOf);
  const rejected = arrivals.filter((o) => o.disposition === "quarantined");
  const counts = (keys: string[]) =>
    [...Map.groupBy(keys, (s) => s)].map(([value, row]) => ({ value, count: row.length }));
  return {
    k,
    scope,
    predicate: definition.id,
    catalog: release.k,
    partial: stored.length > 10_000,
    replayed: records.length - arrivals.length,
    arrivals: arrivals.length,
    accepted: arrivals.filter((o) => o.disposition === "accepted").length,
    quarantined: rejected.length,
    quarantineRate: arrivals.length ? rejected.length / arrivals.length : null,
    reasons: counts(rejected.map((o) => o.reason!)),
    kinds: counts(arrivals.map((o) => o.kind)),
    units: counts(arrivals.flatMap((o) => (o.claim.qualifiers.unit ? [o.claim.qualifiers.unit] : []))),
    needsReview: rejected.length > 0,
  };
}

// Advisory only. Inputs are already constrained to one scope and revision.
// Cap pair comparisons and output independently of the proposal read limit.
export function clusterTerms(terms: Map<string, Proposal[]>) {
  const candidates = [...terms].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).slice(0, 128);
  const neighborhoods = candidates.map(([predicate, rows]) => {
    const keys = new Set<string>();
    for (const { claim } of rows) {
      keys.add("s:" + claim.subject);
      keys.add("o:" + digest(claim.value));
    }
    return { predicate, keys };
  });
  const pairs = [];
  for (const [index, left] of neighborhoods.entries()) {
    for (const right of neighborhoods.slice(index + 1)) {
      const [small, large] =
        left.keys.size < right.keys.size ? [left.keys, right.keys] : [right.keys, left.keys];
      let shared = 0;
      for (const key of small) if (large.has(key)) shared++;
      if (!shared) continue;
      const jaccard = shared / (small.size + large.size - shared);
      pairs.push({ left: left.predicate, right: right.predicate, shared, jaccard });
    }
  }
  pairs.sort((a, b) => b.jaccard - a.jaccard || b.shared - a.shared);
  const threshold = 0.5;
  const adjacent = new Map(neighborhoods.map((n) => [n.predicate, new Set<string>()]));
  for (const { left, right, jaccard } of pairs) {
    if (jaccard < threshold) break;
    adjacent.get(left)!.add(right);
    adjacent.get(right)!.add(left);
  }
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const [term, neighbors] of adjacent) {
    if (!neighbors.size || seen.has(term)) continue;
    const group = new Set([term]);
    for (const member of group) {
      seen.add(member);
      for (const neighbor of adjacent.get(member)!) group.add(neighbor);
    }
    groups.push([...group].sort());
  }
  return {
    clusters: pairs.slice(0, 100),
    clustersPartial: terms.size > 128 || pairs.length > 100,
    neighborhoodGroups: { advisory: true, threshold, partial: terms.size > 128, groups },
  };
}
