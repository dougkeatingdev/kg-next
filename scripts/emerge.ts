import assert from "node:assert/strict";
import { z } from "zod";
import { digest, identifySchema, publishSchema, releaseSchema, stageSchema } from "../src/contracts";

const operations = {
  "x-triples": "Exists", "e-triples": "Add", "ee-triples": "Mint+Add",
  "ee-kg-triples": "Infer", "d-triples": "Deprecate",
} as const;
const qid = z.string().regex(/^Q\d+$/);
const pid = z.string().regex(/^P\d+$/);
const sample = z.object({
  id: z.string(), date: z.iso.datetime(), revision: z.number().int(), title: z.string(), passage: z.string(),
  targets: z.array(z.tuple([
    z.enum(operationsKeys()), z.tuple([qid, pid, qid]), z.tuple([z.string(), z.string(), z.string()]),
    z.enum(["P580", "P582"]).nullable(), z.iso.date().nullable(),
  ])).min(1),
});
function operationsKeys() {
  return Object.keys(operations) as (keyof typeof operations)[];
}

// This projection is specific to the pinned records. In each Mint+Add and
// Infer triple only the head is emerging. All other endpoints are pre-existing.
export function emergeCases(input: string) {
  const rows = input.trim().split(/\r?\n/).map(line => sample.parse(JSON.parse(line)));
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  const predicates = new Map<string, string>();
  for (const row of rows) for (const [, [, pid], [, name]] of row.targets) predicates.set(pid, name);
  const release = releaseSchema.parse({ operation: "emerge-catalog-v1", base: 0, catalog: {
    mode: "fixed", predicates: [...predicates].map(([id, name]) => ({
      id, aliases: [name], kind: "entity", cardinality: "set",
    })),
  } });
  return rows.map(row => {
    const scope = "update_" + digest(row.id).slice(0, 16);
    const snapshot = row.date.slice(0, 4) + "-01-01";
    const known = new Map<string, string>();
    const targets = row.targets.map(([key, triple, labels, qualifier, date]) => {
      const operation = operations[key];
      if (operation !== "Mint+Add" && operation !== "Infer") known.set(triple[0], labels[0]);
      known.set(triple[2], labels[2]);
      return { operation, triple, labels, qualifier, date };
    });
    const prior = targets.filter(t => t.operation === "Exists" || t.operation === "Deprecate");
    // Synthetic verbalizations cite the projected starting state only. Do not
    // expose qualifiers, future facts, operation names or newly minted IDs.
    function evidence(kind: string, lines: string[]) {
      const id = scope + "_" + kind;
      let text = "";
      const spans = lines.map(line => {
        const start = text.length;
        text += line + "\n";
        return { start, end: text.length - 1, validFrom: snapshot };
      });
      const source = { id, family: scope, revision: snapshot, text };
      return { body: { source, scope, base: 1, operation: id }, spans };
    }
    const names = [...known].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const aliases = evidence("entities", names.map(([id, name]) => id + " = " + name));
    const identify = identifySchema.parse({ ...aliases.body, links: names.map(([entity, target], i) =>
      ({ entity, target, kind: "alias", ...aliases.spans[i] })) });
    const facts = evidence("facts", prior.map(t => t.triple.join(" ")));
    const publish = prior.length ? publishSchema.parse({ ...facts.body, base: 2,
      claims: prior.map(({ triple: [subject, predicate, entity] }, i) =>
        ({ subject, predicate, value: { entity }, ...facts.spans[i] })) }) : undefined;
    const seed = { scope, snapshot, revisionDate: row.date, release, identify, publish };
    const document = stageSchema.parse({ scope, operation: scope + "_" + row.revision,
      source: { id: scope, family: scope, revision: String(row.revision), text: row.passage } });
    const gold = { scope, dataset: "emerge", originalId: row.id, title: row.title,
      wikipedia: "https://en.wikipedia.org/w/index.php?oldid=" + row.revision, targets };
    return { seed, document, gold };
  });
}

export function updateCoverage(rows: ReturnType<typeof emergeCases>) {
  return Object.values(operations).map(operation => {
    const hits = rows.map(row => row.gold.targets.filter(t => t.operation === operation).length);
    return { operation, passages: hits.filter(Boolean).length, targets: hits.reduce((a, b) => a + b, 0) };
  });
}
