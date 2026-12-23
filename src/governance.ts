import type { Surreal, RecordId } from "surrealdb";
import { analyze, candidateMapping, groupTerms, labelsFor, proposals, type Proposal } from "./discovery";
import {
  check,
  digest,
  interpret,
  sourceSchema,
  catalogSchema,
  type Catalog,
  type Evaluation,
  type Rollback,
} from "./contracts";
import { OPEN, type Version } from "./types";
import { record } from "./database";
import { allowSource } from "./removal";

export type Report = ReturnType<typeof analyze>["summary"] & { promoted: boolean };

// A successful policy decision reinterprets the immutable source spans. Read
// each source once and preserve its scope, authority and valid time. The
// original provisional observations remain available at the previous K.
export async function reinterpret(
  db: Surreal,
  command: Pick<Evaluation, "operation" | "base" | "scope">,
  selected: Proposal[],
  catalog: Catalog,
  blocked: Set<string>,
) {
  const inputs: ReturnType<typeof interpret>[] = [];
  const sources = Map.groupBy(selected, (r) => r.sourceKey);
  for (const [key, rows] of sources) {
    const [stored] = await db.query<[{ body: string; fingerprint: string }[]]>(
      "SELECT body,fingerprint FROM $rid WHERE domain=$scope",
      { rid: record("source", key), scope: command.scope },
    );
    const item = stored[0];
    check(item, "Replay source is unavailable", 409);
    const source = sourceSchema.parse(JSON.parse(item.body));
    for (const o of rows) {
      const pub = {
        operation: command.operation,
        base: command.base,
        scope: command.scope,
        authority: o.authority,
        source,
        claims: [o.claim],
        replayOf: o.uid,
        documents: o.document ? [o.document] : undefined,
      };
      allowSource(blocked, pub, key);
      const result = interpret(pub, catalog, command.base + 1, inputs.length);
      check(
        result.changes.length === 1 &&
          result.sourceKey === key &&
          result.fingerprint === o.fingerprint &&
          item.fingerprint === result.fingerprint &&
          result.observations[0]?.quote === o.quote,
        "Replay would change the original evidence",
        409,
      );
      inputs.push(result);
    }
  }
  return inputs;
}

// Called only inside the serialized publisher, after receipt lookup and the
// base check. The commit checks the same head again before writing anything.
export async function prepareEvaluation(
  db: Surreal,
  command: Evaluation,
  current: Catalog,
  blocked: Set<string>,
) {
  const { scope, predicate, base, reviewer, dataset, labels } = command;
  check(current.mode !== "fixed", "Fixed catalogs require explicit owner changes", 409);
  const rows = await proposals(db, scope, base, current, predicate);
  check(rows.length, "No unresolved candidate in this scope", 404);
  const prior = await labelsFor(db, groupTerms(rows), base);
  const { summary, definition, additions, replay, mapping } = analyze(
    rows,
    current,
    prior.get(candidateMapping(rows)) ?? [],
    Date.now(),
    labels,
  );
  const promoted = summary.blockers.length === 0;
  const evaluation: Report = { ...summary, promoted };
  const catalog = promoted ? { ...current, predicates: [...current.predicates, definition] } : undefined;
  const inputs = catalog ? await reinterpret(db, command, replay, catalog, blocked) : [];
  const k = base + 1;
  const audit = {
    domain: scope,
    k,
    sources: [...new Set(rows.map((r) => r.sourceKey))].map((key) => record("source", key)),
    body: JSON.stringify({ k, base, reviewer, dataset, mapping, labels, evaluation }),
  };
  return {
    catalog,
    inputs,
    evaluation,
    audit,
    labels: additions.map((l) => ({
      rid: record("label", digest([mapping, l.uid])),
      data: { domain: scope, k, term: predicate, ...l },
    })),
  };
}

export async function audits(db: Surreal, scopes: string[], k: number) {
  const [rows] = await db.query<[{ k: number; body: string }[]]>(
    "SELECT k,body FROM kg_audit WHERE domain IN $scopes AND k <= $k ORDER BY k DESC LIMIT 101",
    { scopes, k },
  );
  return { k, audits: rows.slice(0, 100).map((r) => JSON.parse(r.body)), partial: rows.length > 100 };
}

// Only the most recent catalog addition can be undone automatically. Do not
// drop later writes, or restore an old catalog over intervening owner edits.
export async function prepareRollback(db: Surreal, cmd: Rollback, current: { k: number; catalog: Catalog }) {
  const { base, promotion, reason, reviewer } = cmd;
  check(current.k === promotion, "Rollback requires the latest catalog release", 409);
  const [records] = await db.query<[{ sources: RecordId[]; body: string }[]]>(
    "SELECT sources,body FROM $rid WHERE domain='public'",
    { rid: record("audit", promotion) },
  );
  const prior = records[0];
  const report: Report | undefined = prior && JSON.parse(prior.body).evaluation;
  check(
    prior && report?.promoted && current.catalog.governance,
    "Release is not an intact automatic promotion",
    409,
  );
  const term = report.predicate;
  const [dependent, active] = await db.query<[{ k: number }[], { body: string }[]]>(
    `SELECT k FROM kg_observation WHERE term=$term AND k>$promotion AND disposition='accepted' LIMIT 1;
     SELECT body FROM kg_assertion WHERE pred=$term AND kt=$open LIMIT 1001;`,
    { term, promotion, open: OPEN },
  );
  const close: Version[] = active.map((r) => JSON.parse(r.body));
  check(
    !dependent.length &&
      close.length === report.replayable &&
      close.every((v) => v.scope === "public" && v.knownFrom === promotion),
    "Dependent publications or missing evidence require an owner migration",
    409,
  );
  const policy = current.catalog.governance;
  const catalog = catalogSchema.parse({
    ...current.catalog,
    predicates: current.catalog.predicates.filter((p) => p.id !== term),
    governance: { ...policy, protected: [...policy.protected, term] },
  });
  const k = base + 1;
  const rollback = { promotion, predicate: term };
  const audit = {
    domain: "public",
    k,
    sources: prior.sources,
    body: JSON.stringify({ k, base, reviewer, reason, rollback }),
  };
  return { catalog, close, rollback, audit };
}
