import type { Surreal } from "surrealdb";
import { catalogSchema, check, digest, vocabulary, type Catalog } from "./contracts";
import { ruleTarget, type ApplyCrosswalk, type CrosswalkRequest } from "./crosswalk-schema";
import { proposals } from "./discovery";
import { reinterpret } from "./governance";
import { qualifierError } from "./ontology";
import { record } from "./database";

const PAGE = 250;
type Plan = CrosswalkRequest["plan"];

function validatePlan(catalog: Catalog, { predicate, rules }: Plan) {
  const known = vocabulary(catalog);
  check(
    !known.has(predicate) && !catalog.crosswalks?.some((m) => m.predicate === predicate),
    "Crosswalk name collision",
    409,
  );
  const split = rules.length > 1;
  check(!split || new Set(rules.map((r) => r.target)).size >= 2, "A split requires different targets");
  for (const [i, rule] of rules.entries()) {
    const p = known.get(rule.target);
    check(p?.id === rule.target, "Expected an approved canonical target");
    const constrained = !!rule.kind || !!rule.unit || !!Object.keys(rule.qualifiers ?? {}).length;
    check(split === constrained, "Use one unconditional alias or disjoint split rules");
    check(!rule.kind || rule.kind === p.kind, "Incompatible target kind");
    check(!rule.unit || rule.unit === p.unit, "Incompatible target unit");
    for (const other of rules.slice(0, i)) {
      const separate =
        (rule.kind && other.kind && rule.kind !== other.kind) ||
        (rule.unit && other.unit && rule.unit !== other.unit) ||
        Object.entries(rule.qualifiers ?? {}).some(
          ([key, value]) =>
            other.qualifiers && Object.hasOwn(other.qualifiers, key) && other.qualifiers[key] !== value,
        );
      check(separate, "Overlapping crosswalk rules");
    }
  }
  return known;
}

// Recompute the exact public proposal cohort at the reviewed revision. A
// removal, even in an earlier page, invalidates the review before more writes.
export async function planCrosswalk(db: Surreal, graph: string, q: CrosswalkRequest, pinned: Catalog) {
  const { scope, snapshot, plan } = q;
  const known = validatePlan(pinned, plan);
  const rows = await proposals(db, scope, snapshot, pinned, plan.predicate);
  check(rows.length, "No unresolved public observations", 404);
  const counts = new Map<string, number>();
  for (const row of rows) {
    check(row.claim.action === "assert", "Corrections require individual review", 409);
    const target = ruleTarget(plan, row.kind, row.claim.qualifiers);
    check(target, "Unmatched observation in crosswalk", 409);
    const p = known.get(target)!;
    check(
      p.kind === row.kind && p.unit === row.claim.qualifiers.unit && !qualifierError(p, row.claim.qualifiers),
      "Incompatible target kind, qualifier or unit",
      409,
    );
    counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  check(
    plan.rules.every((r) => counts.has(r.target)),
    "Missing public evidence for a crosswalk target",
  );
  const fingerprint = digest([
    graph,
    scope,
    snapshot,
    plan,
    pinned,
    rows.map((o) => [o.uid, o.fingerprint, o.claim, o.authority]),
  ]);
  const preview = {
    scope,
    snapshot,
    plan,
    fingerprint,
    total: rows.length,
    pageSize: PAGE,
    targets: [...counts].map(([target, count]) => ({ target, count })),
  };
  return { rows, preview };
}

export async function prepareCrosswalk(
  db: Surreal,
  graph: string,
  cmd: ApplyCrosswalk,
  pinned: Catalog,
  current: Catalog,
  blocked: Set<string>,
) {
  const { scope, plan, snapshot, base, reviewer, cursor, fingerprint } = cmd;
  const mappings = current.crosswalks ?? [];
  const prior = mappings.find((m) => m.predicate === plan.predicate);
  check(
    prior ? prior.fingerprint === fingerprint && prior.snapshot === snapshot : snapshot === base,
    "Stale crosswalk preview",
    409,
  );
  check((prior?.cursor ?? 0) === cursor, "Stale crosswalk cursor", 409);
  const { rows, preview } = await planCrosswalk(db, graph, cmd, pinned);
  check(preview.fingerprint === fingerprint && cursor < rows.length, "Stale or completed crosswalk", 409);
  const selected = rows.slice(cursor, cursor + PAGE);
  const next = cursor + selected.length;
  const entry = { ...plan, snapshot, fingerprint, cursor: next, total: rows.length };
  const catalog = catalogSchema.parse({
    ...current,
    crosswalks: prior ? mappings.map((m) => (m === prior ? entry : m)) : [...mappings, entry],
  });
  const inputs = await reinterpret(db, cmd, selected, catalog, blocked);
  const progress = { fingerprint, snapshot, cursor: next, total: rows.length, done: next === rows.length };
  const k = base + 1;
  const audit = {
    domain: scope,
    k,
    sources: [...new Set(selected.map((o) => o.sourceKey))].map((key) => record("source", key)),
    body: JSON.stringify({
      k,
      base,
      reviewer,
      plan,
      crosswalk: progress,
      observations: selected.map((o) => o.uid),
    }),
  };
  return { catalog, inputs, progress, audit };
}
