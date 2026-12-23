import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { identifySchema, publishSchema, releaseSchema, scopeId, stageSchema } from "../../src/contracts";

export const tiers = ["smoke", "core", "expanded"] as const;
export type Tier = (typeof tiers)[number];

const seedSchema = z.strictObject({
  scope: scopeId,
  snapshot: z.iso.date(),
  revisionDate: z.iso.datetime(),
  release: releaseSchema,
  identify: identifySchema,
  publish: publishSchema.optional(),
});

export type CorpusCase = {
  request: z.infer<typeof stageSchema>;
  seed?: z.infer<typeof seedSchema>;
};

async function rows<T>(path: string, schema: z.ZodType<T>): Promise<T[]> {
  const lines = (await readFile(path, "utf8")).split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line, i) => {
    try {
      return schema.parse(JSON.parse(line));
    } catch (cause) {
      throw new Error(`Invalid corpus row at ${path}:${i + 1}`, { cause });
    }
  });
}

export async function loadTier(tier: Tier, root = "data/mixed-corpus"): Promise<CorpusCase[]> {
  const dir = join(root, z.enum(tiers).parse(tier));
  const [qa, updates, seeds] = await Promise.all([
    rows(join(dir, "documents.jsonl"), stageSchema),
    rows(join(dir, "updates", "documents.jsonl"), stageSchema),
    rows(join(dir, "updates", "seeds.jsonl"), seedSchema),
  ]);
  const byScope = new Map<string, z.infer<typeof seedSchema>>();
  for (const seed of seeds) {
    const { scope, identify, publish } = seed;
    if (identify.scope !== scope || (publish && publish.scope !== scope)) {
      throw new Error(`Seed operation scope mismatch for ${scope}`);
    }
    if (byScope.has(scope)) throw new Error(`Duplicate seed scope ${scope}`);
    byScope.set(scope, seed);
  }

  const scopes = new Set<string>();
  for (const { scope } of [...qa, ...updates]) {
    if (scopes.has(scope)) throw new Error(`Duplicate document scope ${scope}`);
    scopes.add(scope);
  }
  const cases: CorpusCase[] = [];
  for (const request of qa) {
    const { text, revision } = request.source;
    if (createHash("sha256").update(text).digest("hex") !== revision) {
      throw new Error(`QA source revision mismatch for ${request.scope}`);
    }
    cases.push({ request });
  }
  for (const request of updates) {
    const seed = byScope.get(request.scope);
    if (!seed) throw new Error(`Missing seed for ${request.scope}`);
    byScope.delete(request.scope);
    cases.push({ request, seed });
  }
  if (byScope.size) throw new Error(`Unmatched seed for ${byScope.keys().next().value}`);
  return cases;
}
