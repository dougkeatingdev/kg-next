import type { Surreal } from "surrealdb";
import {
  catalogSchema,
  check,
  digest,
  identifySchema,
  publishSchema,
  type resolveEntitySchema,
  type Catalog,
} from "./contracts";
import { subtypeMatcher } from "./ontology";
import { record } from "./database";
import { identityWindows, type IdentityWindow } from "./identity-view";
import { resolveVisible } from "./timeline";
import { OPEN, type Change, type IdentityProof, type Segment, type Version } from "./types";
import type { z } from "zod";

const redirect = "@identity/redirect";
const external = "@identity/external";
const alias = "@identity/alias";
const type = "@identity/type";

export const identityCatalog = catalogSchema.parse({
  mode: "fixed",
  predicates: [
    { id: redirect, kind: "entity", cardinality: "one" },
    { id: external, kind: "string", cardinality: "one" },
    { id: alias, kind: "string", cardinality: "set" },
    { id: type, kind: "string", cardinality: "set" },
  ],
});
export function identityCommand(input: unknown, scopes: string[]) {
  const { links, ...data } = identifySchema.parse(input);
  check(scopes.includes(data.scope), "Scope unavailable", 403);
  const claims = links.map(({ kind, entity, target, namespace, ...rest }) => {
    check(kind !== "redirect" || entity !== target, "Self redirect", 409);
    return {
      ...rest,
      subject: entity,
      predicate: "@identity/" + kind,
      value: kind === "redirect" ? { entity: target } : { scalar: target },
      qualifiers: namespace ? { namespace } : {},
    };
  });
  return { ...publishSchema.parse({ ...data, claims }), identity: true as const };
}

type Bounds = { k: number; from: number; to: number };
type Stored = { kt: number; body: string };
const eligible = "domain IN $scopes AND kf <= $k AND kt > $k AND vf < $to AND vt > $from";
export async function loadIdentities(db: Surreal, scopes: string[], bounds: Bounds, all: boolean) {
  const params = { ...bounds, scopes, redirect, external };
  if (!all) {
    const [any] = await db.query<[unknown[]]>(
      `SELECT id FROM kg_identity WHERE ${eligible} AND pred=$redirect LIMIT 1`,
      params,
    );
    if (!any.length) return [];
  }
  const [rows] = await db.query<[Stored[]]>(
    `SELECT kt,body FROM kg_identity WHERE ${eligible} ${all ? "" : "AND pred IN [$redirect,$external]"} LIMIT 25001`,
    params,
  );
  check(rows.length <= 25_000, "Narrow the identity interval", 413);
  return rows.map((row) => ({ ...JSON.parse(row.body), knownTo: row.kt }) as Version);
}
export async function identityView(db: Surreal, scopes: string[], bounds: Bounds) {
  const rows = await loadIdentities(db, scopes, bounds, false);
  if (!rows.length) return [];
  const windows = identityWindows(rows, bounds.from, bounds.to);
  return windows.some((w) => w.links.some((link) => link.predicate === redirect)) ? windows : [];
}

// Validate the prospective graph before advancing K. A restricted publication
// cannot change a public decision. Multi-domain conflicts fail at read time.
export async function identityEdits(
  db: Surreal,
  scope: string,
  k: number,
  close: Version[],
  create: Version[],
) {
  const old = await loadIdentities(db, [scope], { k: k - 1, from: -OPEN, to: OPEN }, true);
  const closed = new Set(close.map((v) => v.id));
  identityWindows([...old.filter((v) => !closed.has(v.id)), ...create], -OPEN, OPEN);
  return {
    closes: close.map((v) => record("identity", v.id)),
    creates: create.map((v) => ({
      rid: record("identity", v.id),
      data: {
        subj: v.subject,
        domain: v.scope,
        pred: v.predicate,
        slot: v.slot,
        vf: v.from,
        vt: v.to,
        kf: k,
        kt: OPEN,
        evidence: v.evidence.map((e) => record("observation", e.observation)),
        body: JSON.stringify(v),
      },
    })),
  };
}
function linkProof(v: Version): IdentityProof {
  const { id, subject, predicate, value, qualifiers, scope, evidence } = v;
  return { id, subject, predicate, value, qualifiers, scope, evidence };
}
export function chainProof(w: IdentityWindow, ids: string[]) {
  // A shared suffix needs one traversal and one copy of each supporting link.
  const visited = new Set<string>();
  return ids.flatMap((id) => w.chain(id, visited)).map(linkProof);
}

export function members(windows: IdentityWindow[], id: string) {
  const result = new Set([id]);
  for (const w of windows) {
    const canonical = w.canonical(id);
    result.add(canonical);
    for (const link of w.links)
      if (link.predicate === redirect && w.canonical(link.subject) === canonical) result.add(link.subject);
  }
  return [...result];
}

// Remap both endpoints before evaluating slots. A version is never rewritten
// in storage, and its proof identifies each redirect used in this view.
export function project(
  rows: Version[],
  windows: IdentityWindow[],
  catalog: Catalog,
  selector?: string,
  inverse?: { object: string; rivals: Segment[] },
) {
  check(rows.length * windows.length <= 500_000, "Narrow the identity-aware view", 413);
  const cardinality = new Map(catalog.predicates.map((p) => [p.id, p.cardinality]));
  const segments: Segment[] = [];
  const ends = new Map<string, Segment>();
  let work = 0;
  for (const w of windows) {
    const visible: Version[] = [];
    for (const v of rows) {
      if (v.from >= w.to || v.to <= w.from) continue;
      const subject = w.canonical(v.subject);
      if (selector && w.canonical(selector) !== subject) continue;
      const object = "entity" in v.value ? v.value.entity : undefined;
      const value = object ? { entity: w.canonical(object) } : v.value;
      const links = chainProof(w, [
        v.subject,
        ...(object ? [object] : []),
        ...(selector ? [selector] : []),
        ...(inverse ? [inverse.object] : []),
      ]);
      work += links.length;
      check(work <= 100_000, "Too many identity proofs", 413);
      if (!links.length) {
        visible.push(v);
        continue;
      }
      const base = [subject, v.predicate, v.qualifiers];
      check(cardinality.has(v.predicate), "Missing predicate in identity view", 409);
      const slot = digest(cardinality.get(v.predicate) === "one" ? base : [...base, value]);
      const fact = digest([...base, value, v.negative]);
      visible.push({
        ...v,
        subject,
        value,
        slot,
        fact,
        identity: { originalSubject: v.subject, originalValue: v.value, links },
      });
    }
    for (const s of resolveVisible(visible, w.from, w.to)) {
      const v = s.version;
      // Resolve the complete forward slot before filtering on its object.
      if (inverse && (!("entity" in v.value) || v.value.entity !== w.canonical(inverse.object))) {
        if (s.disputed) inverse.rivals.push(s);
        continue;
      }
      const key = JSON.stringify([v.id, v.fact, s.disputed, v.identity?.links.map((link) => link.id)]);
      const last = ends.get(key);
      if (last && last.to === s.from) last.to = s.to;
      else {
        segments.push(s);
        ends.set(key, s);
      }
    }
  }
  return segments;
}

const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

// Suggestions are local to the source's own scope. Never write an alias
// match back into accepted data without an explicit, reviewed binding.
type Mention = { subject: string; value: Version["value"]; validFrom: string | null; validTo: string | null };
export async function bindingReviews(db: Surreal, scope: string, k: number, proposals: Mention[]) {
  const spans = proposals.map((p) => ({
    from: p.validFrom ? Date.parse(p.validFrom) : -OPEN,
    to: p.validTo ? Date.parse(p.validTo) : OPEN,
  }));
  if (!spans.length) return [];
  const from = Math.min(...spans.map((s) => s.from)),
    to = Math.max(...spans.map((s) => s.to));
  const rows = await loadIdentities(db, [scope], { from, to, k }, true);
  if (!rows.some((r) => r.predicate === alias)) return [];
  const reviews = [];
  for (const window of identityWindows(rows, from, to)) {
    const names = new Map<string, Set<string>>();
    for (const link of window.links) {
      if (link.predicate !== alias || !("scalar" in link.value)) continue;
      const key = normalize(String(link.value.scalar));
      if (!names.has(key)) names.set(key, new Set());
      names.get(key)!.add(window.canonical(link.subject));
    }
    for (const [index, p] of proposals.entries()) {
      const lo = Math.max(window.from, spans[index]!.from),
        hi = Math.min(window.to, spans[index]!.to);
      if (lo >= hi) continue;
      for (const [role, mention] of [
        ["subject", p.subject],
        ["object", "entity" in p.value ? p.value.entity : undefined],
      ] as const) {
        if (!mention) continue;
        const ids = names.get(normalize(mention));
        if (!ids || (ids.size === 1 && ids.has(window.canonical(mention)))) continue;
        check(reviews.length < 1000 && ids.size <= 100, "Narrow the document identity review", 413);
        reviews.push({ index, role, mention, from: lo, to: hi, candidates: [...ids].sort() });
      }
    }
  }
  return reviews;
}
export function resolveCandidates(
  window: IdentityWindow,
  q: z.infer<typeof resolveEntitySchema>,
  eligible?: Set<string>,
  catalog?: Catalog,
) {
  const matchesType = catalog && subtypeMatcher(catalog);
  const byEntity = Map.groupBy(window.links, (v) => window.canonical(v.subject));
  const results = [];
  for (const [entity, links] of byEntity) {
    if (eligible && !eligible.has(entity)) continue;
    const types = links.filter(
      (v) =>
        v.predicate === type &&
        "scalar" in v.value &&
        (!q.type ||
          v.value.scalar === q.type ||
          (typeof v.value.scalar === "string" && matchesType?.(v.value.scalar, q.type))),
    );
    if (q.type && !types.length) continue;
    const matches = links.filter((v) => {
      if (q.external)
        return (
          v.predicate === external &&
          v.qualifiers.namespace === q.external.namespace &&
          "scalar" in v.value &&
          v.value.scalar === q.external.key
        );
      if (v.subject === q.mention || entity === q.mention) return true;
      return (
        v.predicate === alias &&
        "scalar" in v.value &&
        normalize(String(v.value.scalar)) === normalize(q.mention!)
      );
    });
    if (!matches.length) continue;
    const direct = [...matches, ...(q.type ? types : [])];
    const proofs = [
      ...direct.map(linkProof),
      ...chainProof(
        window,
        direct.map((l) => l.subject),
      ),
    ];
    results.push({ entity, links: [...new Map(proofs.map((p) => [p.id, p])).values()] });
  }
  results.sort((a, b) => (a.entity < b.entity ? -1 : a.entity > b.entity ? 1 : 0));
  return {
    from: window.from,
    to: window.to,
    status: results.length > 1 ? "ambiguous" : results.length ? "resolved" : "unknown",
    truncated: results.length > q.limit,
    candidates: results.slice(0, q.limit),
  };
}

// Validate accepted changes against the prior knowledge revision. Unrelated
// scopes cannot lend a type or redirect, even for a privileged publisher.
export async function validateChangeTypes(db: Surreal, changes: Change[], catalog: Catalog, k: number) {
  const definitions = new Map(catalog.predicates.map((p) => [p.id, p]));
  const typed = changes.filter((c) => {
    const p = definitions.get(c.predicate);
    return c.action !== "retract" && (p?.domain || p?.range);
  });
  if (!typed.length) return;
  const matches = subtypeMatcher(catalog);
  for (const [scope, group] of Map.groupBy(typed, (c) => c.scope)) {
    const from = Math.min(...group.map((c) => c.from));
    const to = Math.max(...group.map((c) => c.to));
    const links = await loadIdentities(db, [scope], { k, from, to }, true);
    const windows = identityWindows(links, from, to);
    check(windows.length * group.length <= 500_000, "Narrow the typed publication interval", 413);
    for (const w of windows) {
      const members = new Map<string, Set<string>>();
      for (const link of w.links) {
        if (
          link.predicate !== type ||
          link.negative ||
          !("scalar" in link.value) ||
          typeof link.value.scalar !== "string"
        )
          continue;
        const subject = w.canonical(link.subject);
        if (!members.has(subject)) members.set(subject, new Set());
        members.get(subject)!.add(link.value.scalar);
      }
      const hasType = (entity: string, expected: string) => {
        for (const id of members.get(w.canonical(entity)) ?? []) if (matches(id, expected)) return true;
        return false;
      };
      for (const c of group) {
        if (c.from >= w.to || c.to <= w.from) continue;
        const p = definitions.get(c.predicate)!;
        check(
          !p.domain || hasType(c.subject, p.domain),
          "Missing domain type for the full valid interval",
          409,
        );
        check(
          !p.range || ("entity" in c.value && hasType(c.value.entity, p.range)),
          "Missing range type for the full valid interval",
          409,
        );
      }
    }
  }
}
