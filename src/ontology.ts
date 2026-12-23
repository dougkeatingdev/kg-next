import { z } from "zod";
import { check, type Catalog } from "./contracts";

type Predicate = Catalog["predicates"][number];

export function inversePredicate(catalog: Catalog, name: string) {
  return catalog.predicates.find((p) => p.inverse === name)?.id;
}

export function typeExpansion(catalog: Catalog) {
  const parents = new Map(catalog.types?.map((t) => [t.id, t.subTypeOf ?? []]));
  return (child: string) => {
    const result = new Set([child]);
    for (const id of result) for (const parent of parents.get(id) ?? []) result.add(parent);
    return result;
  };
}

// Build once per request. Walk only the ancestors required for this query.
export function subtypeMatcher(catalog: Catalog) {
  const parents = new Map(catalog.types?.map((t) => [t.id, t.subTypeOf ?? []]));
  return (child: string, parent: string) => {
    if (child === parent) return true;
    const pending = new Set([child]);
    for (const id of pending) {
      for (const ancestor of parents.get(id) ?? []) {
        if (ancestor === parent) return true;
        pending.add(ancestor);
      }
    }
    return false;
  };
}
export function isSubtype(catalog: Catalog, child: string, parent: string) {
  return subtypeMatcher(catalog)(child, parent);
}

export function validateOntology(previous: Catalog, next: Catalog) {
  const types = next.types ?? [];
  const parents = new Map(types.map((t) => [t.id, t.subTypeOf ?? []]));
  check(parents.size === types.length, "Duplicate type ID");
  const children = new Map<string, string[]>();
  const remaining = new Map<string, number>();
  const roots: string[] = [];
  for (const [id, bases] of parents) {
    check(new Set(bases).size === bases.length, "Duplicate parent type");
    remaining.set(id, bases.length);
    if (!bases.length) roots.push(id);
    for (const base of bases) {
      check(parents.has(base), "Unknown parent type " + base);
      if (!children.has(base)) children.set(base, []);
      children.get(base)!.push(id);
    }
  }
  for (const root of roots) {
    for (const child of children.get(root) ?? []) {
      const count = remaining.get(child)! - 1;
      remaining.set(child, count);
      if (!count) roots.push(child);
    }
  }
  check(roots.length === types.length, "Type hierarchy cycle");
  for (const t of previous.types ?? []) {
    const bases = parents.get(t.id);
    check(
      bases && bases.length === (t.subTypeOf?.length ?? 0) && bases.every((b) => t.subTypeOf?.includes(b)),
      "Existing types must retain their parents",
    );
  }
  for (const p of next.predicates) {
    check(!p.domain || parents.has(p.domain), "Unknown predicate domain");
    check(!p.range || parents.has(p.range), "Unknown predicate range");
    check(p.kind === "entity" || (!p.range && !p.inverse), "Only entity predicates support range or inverse");
    const keys = new Set<string>();
    for (const q of p.qualifiers ?? []) {
      check(!keys.has(q.id), "Duplicate qualifier " + q.id);
      keys.add(q.id);
      if (q.id === "unit")
        check(
          p.kind === "number" && q.kind === "string",
          "Units require a numeric predicate and string qualifier",
        );
    }
  }
}

export function qualifierSignature(p: Predicate) {
  return p.qualifiers
    ?.map((q) => [q.id, q.kind, q.required ?? false] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

const calendarDate = z.iso.date();
export function qualifierError(p: Predicate, values: Record<string, string>) {
  if (p.unit && values.unit !== p.unit) return "Expected unit " + p.unit;
  if (!p.qualifiers) return;
  const allowed = new Set<string>(p.unit ? ["unit"] : []);
  for (const q of p.qualifiers) {
    allowed.add(q.id);
    if (!Object.hasOwn(values, q.id)) {
      if (q.required) return "Missing qualifier " + q.id;
      continue;
    }
    const s = values[q.id]!;
    if (
      (q.kind === "boolean" && s !== "true" && s !== "false") ||
      (q.kind === "number" && (!Number.isFinite(Number(s)) || String(Number(s)) !== s)) ||
      (q.kind === "date" && !calendarDate.safeParse(s).success)
    )
      return "Expected " + q.kind + " qualifier " + q.id;
  }
  for (const key of Object.keys(values)) if (!allowed.has(key)) return "Unknown qualifier " + key;
}
