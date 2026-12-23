import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { loadTier, tiers, type Tier } from "../preprocessing/input";

export type QA = { scope: string; question: string; documents: string[] };
export type Update = { scope: string; question: string; passage: string; id: string };
export type Gold = { dataset: string; type: string; abstain: boolean; relevant: number[] };
export type Workload = {
  qa: QA[];
  updates: Update[];
  gold: Map<string, Gold>;
  deprecated: Map<string, boolean>;
};

async function rows<T extends { scope: string }>(path: string, schema: z.ZodType<T>) {
  const result = new Map<string, T>();
  for (const line of (await readFile(path, "utf8")).trimEnd().split(/\r?\n/)) {
    const row = schema.parse(JSON.parse(line));
    if (result.has(row.scope)) throw new Error(`Duplicate scope ${row.scope} in ${path}`);
    result.set(row.scope, row);
  }
  return result;
}

const questionSchema = z.object({
  scope: z.string(),
  questionDate: z.string().optional(),
  ask: z.object({ question: z.string() }),
});
const goldSchema = z.object({
  scope: z.string(),
  dataset: z.string(),
  type: z.string(),
  abstain: z.boolean(),
  sections: z.array(z.object({ start: z.int(), end: z.int(), reference: z.boolean() })),
});
const updateSchema = z.object({
  scope: z.string(),
  targets: z.array(z.object({ operation: z.string(), triple: z.array(z.string()).length(3) })),
});

function documents(text: string) {
  // Sessions can contain paragraph breaks. Only a new timestamp starts another session.
  const stamp = /\d{4}\/\d{2}\/\d{2} \(\w{3}\) \d{2}:\d{2}/;
  const session = new RegExp("^" + stamp.source);
  return text.split(session.test(text) ? new RegExp("\\n\\n(?=" + stamp.source + ")") : "\n\n");
}

function updateId(scope: string, triple: string[]) {
  return createHash("sha256")
    .update(JSON.stringify([scope, triple]))
    .digest("hex");
}

export async function loadWorkload(
  tier: Tier,
  split: "all" | "new" | "strict" = "all",
  root = "data/mixed-corpus",
): Promise<Workload> {
  if (split === "strict" && tier !== "expanded") throw new Error("Strict split requires expanded tier");
  const dir = join(root, tier);
  const cases = await loadTier(tier, root);
  const excluded = new Set<string>();
  const previous = tiers[tiers.indexOf(tier) - 1];
  if (previous && split !== "all") {
    for (const { request } of await loadTier(previous, root)) excluded.add(request.scope);
  }
  if (split === "strict") {
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    for (const scope of z.array(z.string()).parse(manifest.confirmation.sharedBridgeScopes))
      excluded.add(scope);
  }

  const questions = await rows(join(dir, "questions.jsonl"), questionSchema);
  const qa: QA[] = [];
  const updates: Update[] = [];
  for (const { request, seed } of cases) {
    const { scope, source } = request;
    if (excluded.has(scope)) continue;
    if (!seed) {
      const row = questions.get(scope);
      if (!row) throw new Error("Missing question for " + scope);
      const question = (row.questionDate ? row.questionDate + "\n" : "") + row.ask.question;
      qa.push({ scope, question, documents: documents(source.text) });
      continue;
    }
    const names = new Map(
      seed.identify.links.filter((l) => l.kind === "alias").map((l) => [l.entity, l.target]),
    );
    const properties = new Map(seed.release.catalog.predicates.map((p) => [p.id, p.aliases[0]]));
    for (const { subject, predicate, value } of seed.publish?.claims ?? []) {
      if (!("entity" in value)) throw new Error("Expected entity triple for " + scope);
      const labels = [names.get(subject), properties.get(predicate), names.get(value.entity)];
      if (labels.some((label) => !label)) throw new Error("Missing triple alias for " + scope);
      const id = updateId(scope, [subject, predicate, value.entity]);
      updates.push({ scope, question: JSON.stringify(labels), passage: source.text, id });
    }
  }

  // Only scoring reads gold. Offsets verify the independent segmentation, never define it.
  const answers = await rows(join(dir, "gold.jsonl"), goldSchema);
  const gold = new Map<string, Gold>();
  for (const { scope, documents } of qa) {
    const row = answers.get(scope);
    if (!row || row.sections.length !== documents.length)
      throw new Error("Section count mismatch for " + scope);
    const relevant: number[] = [];
    let start = 0;
    documents.forEach((doc, i) => {
      const section = row.sections[i]!;
      if (section.start !== start || section.end !== start + doc.length) {
        throw new Error(`Section offset mismatch for ${scope} at ${i}`);
      }
      if (section.reference) relevant.push(i);
      start += doc.length + 2;
    });
    gold.set(scope, { dataset: row.dataset, type: row.type, abstain: row.abstain, relevant });
  }
  const targets = await rows(join(dir, "updates", "gold.jsonl"), updateSchema);
  const deprecated = new Map<string, boolean>();
  for (const { scope, targets: entries } of targets.values()) {
    if (excluded.has(scope)) continue;
    for (const { operation, triple } of entries) {
      if (operation !== "Deprecate" && operation !== "Exists") continue;
      const id = updateId(scope, triple);
      if (deprecated.has(id)) throw new Error("Duplicate target for " + scope);
      deprecated.set(id, operation === "Deprecate");
    }
  }
  const ids = new Set(updates.map((u) => u.id));
  if (
    ids.size !== updates.length ||
    ids.size !== deprecated.size ||
    updates.some((u) => !deprecated.has(u.id))
  ) {
    throw new Error("Seed triples and scoring targets do not match");
  }
  return { qa, updates, gold, deprecated };
}
