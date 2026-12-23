import type { Catalog } from "../src/contracts";
import { factKey, type Fact } from "./model";

export type SchemaResponse = {
  memberships: { entity: string; type: string; from: number; to: number }[];
  catalog?: Pick<Catalog, "mode" | "predicates">;
};

export type SchemaRow = {
  id: string;
  kind: "string" | "number" | "boolean" | "entity";
  cardinality?: "one" | "set";
  unit?: string;
  aliases: string[];
  description: string;
  sources: string[];
  targets: string[];
  facts: Fact[];
};

function observedKind(value: Fact["value"]): SchemaRow["kind"] {
  if ("entity" in value) return "entity";
  if (typeof value.scalar === "boolean") return "boolean";
  return typeof value.scalar === "number" ? "number" : "string";
}

export function schemaRows(
  facts: Fact[],
  response: SchemaResponse,
  sampleType?: (id: string) => string | undefined,
): SchemaRow[] {
  const memberships = Map.groupBy(response.memberships, (m) => m.entity);
  function types(id: string, fact: Fact) {
    const sample = sampleType?.(id);
    if (sample) return [sample];
    const names = memberships
      .get(id)
      ?.filter((m) => m.from < fact.to && fact.from < m.to)
      .map((m) => m.type);
    return names?.length ? names : ["Entity"];
  }

  const rows = new Map<string, SchemaRow>();
  for (const predicate of response.catalog?.predicates ?? []) {
    rows.set(predicate.id, { ...predicate, sources: [], targets: [], facts: [] });
  }
  const unique = new Map(facts.map((fact) => [factKey(fact), fact]));
  for (const fact of unique.values()) {
    const id = fact.predicate;
    let row = rows.get(id);
    if (!row) {
      row = {
        id,
        kind: observedKind(fact.value),
        aliases: [],
        description: "",
        sources: [],
        targets: [],
        facts: [],
      };
      rows.set(id, row);
    }
    row.facts.push(fact);
  }

  for (const row of rows.values()) {
    const sources = new Set<string>();
    const targets = new Set<string>();
    for (const fact of row.facts) {
      if (fact.negative || fact.disputed) continue;
      for (const type of types(fact.subject, fact)) sources.add(type);
      if ("entity" in fact.value) {
        for (const type of types(fact.value.entity, fact)) targets.add(type);
      }
    }
    row.sources = sources.size ? [...sources].sort() : ["Entity"];
    if (row.kind === "entity") row.targets = targets.size ? [...targets].sort() : ["Entity"];
    else row.targets = [{ string: "String", boolean: "Boolean", number: "Number" }[row.kind]];
  }
  return [...rows.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function normalize(text: string) {
  return text.toLowerCase().replaceAll("_", " ").trim();
}

export function matchesSchema(row: SchemaRow, text: string): boolean {
  const needle = normalize(text);
  return [
    row.id,
    row.kind,
    ...row.aliases,
    row.unit ?? "",
    row.description,
    ...row.sources,
    ...row.targets,
  ].some((field) => normalize(field).includes(needle));
}
