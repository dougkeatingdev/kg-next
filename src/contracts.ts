import { z } from "zod";
import { validateOntology, qualifierSignature, qualifierError } from "./ontology";
import { ruleTarget, storedCrosswalk } from "./crosswalk-schema";
import { createHash } from "node:crypto";
import { OPEN, type Change, type Evidence } from "./types";

export class Fault extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function check(condition: unknown, message: string, status = 400): asserts condition {
  if (!condition) throw new Fault(status, message);
}

export function digest(value: unknown): string {
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((key) => [key, v[key]]),
            )
          : v,
      ),
    )
    .digest("hex");
}
const id = z.string().trim().min(1).max(256);
export const scopeId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const date = z
  .union([
    z.iso.date(),
    z.iso.datetime({ offset: true, precision: 3 }),
    z.iso.datetime({ offset: true, precision: 0 }),
  ])
  .refine((s) => Number.isFinite(Date.parse(s)), "Expected a UTC date or timestamp with an offset");
const revision = z.number().int().nonnegative().lt(OPEN);
const operation = { operation: id, base: revision };
export const predicateSchema = z.strictObject({
  id,
  aliases: z.array(id).max(100).default([]),
  description: z.string().max(1000).default(""),
  kind: z.enum(["string", "number", "boolean", "entity"]),
  cardinality: z.enum(["one", "set"]),
  unit: id.optional(),
  domain: id.optional(),
  range: id.optional(),
  inverse: id.optional(),
  qualifiers: z
    .array(
      z.strictObject({
        id,
        kind: z.enum(["string", "number", "boolean", "date"]),
        required: z.boolean().optional(),
      }),
    )
    .max(100)
    .optional(),
});
// A catalog owner may tighten the evidence gates. The default only shadows
// decisions. Enabling automation never authorizes changing an existing term.
export const governanceSchema = z.strictObject({
  automatic: z.boolean().default(false),
  minFamilies: z.number().int().min(3).max(1000).default(3),
  minSubjects: z.number().int().min(30).max(1000).default(30),
  minWindows: z.number().int().min(2).max(1000).default(2),
  window: z.enum(["day", "revision"]).default("day"),
  cooldownMs: z.number().int().min(0).max(31_536_000_000).default(86_400_000),
  minPrecision: z.number().min(0.95).max(1).default(0.95),
  protected: z.array(id).max(2000).default([]),
});
export const catalogSchema = z.strictObject({
  mode: z.enum(["fixed", "seeded", "learned"]),
  predicates: z.array(predicateSchema).max(2000),
  types: z
    .array(z.strictObject({ id, subTypeOf: z.array(id).max(100).optional() }))
    .max(2000)
    .optional(),
  governance: governanceSchema.optional(),
  crosswalks: z.array(storedCrosswalk).max(2000).optional(),
});
export type Catalog = z.infer<typeof catalogSchema>;
export const releaseSchema = z.strictObject({ ...operation, catalog: catalogSchema });
export const sourceSchema = z.strictObject({
  id,
  revision: id,
  family: id,
  text: z.string().min(1).max(250_000),
  subjects: z.array(id).max(500).optional(),
});
const value = z.union([
  z.strictObject({ entity: id }),
  z.strictObject({ scalar: z.union([z.string().max(4096), z.number().finite(), z.boolean()]) }),
]);
const claim = z.strictObject({
  subject: id,
  predicate: id,
  value,
  negative: z.boolean().default(false),
  qualifiers: z.record(id, id).default({}),
  validFrom: date,
  validTo: date.nullable().default(null),
  action: z.enum(["assert", "replace", "retract"]).default("assert"),
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
});
export const publishSchema = z.strictObject({
  ...operation,
  source: sourceSchema,
  claims: z.array(claim).min(1).max(250),
  scope: scopeId,
  authority: z.number().int().min(0).max(1000).default(0),
});
const identityLink = claim
  .pick({ action: true, validFrom: true, validTo: true, start: true, end: true })
  .extend({
    entity: id,
    target: id,
    kind: z.enum(["alias", "type", "external", "redirect"]),
    namespace: id.optional(),
  })
  .refine((v) => (v.kind === "external") === Boolean(v.namespace), "Only external keys require a namespace");
export const identifySchema = publishSchema.omit({ claims: true }).extend({
  links: z.array(identityLink).min(1).max(250),
});
const stageKey = z.string().regex(/^[0-9a-f]{64}$/);
export const stageSchema = publishSchema.omit({ claims: true, base: true }).extend({
  validFrom: date.optional(),
  validTo: date.nullable().optional(),
  deprecate: z
    .array(z.uuid())
    .min(1)
    .max(8)
    .refine((ids) => new Set(ids).size === ids.length)
    .optional(),
  chunkSize: z.number().int().min(256).max(60_000).default(12_000),
  overlap: z.number().int().min(0).max(4096).optional(),
});
export const documentSchema = z.strictObject({ stage: stageKey });
export const commitDocumentSchema = documentSchema.extend({
  ...operation,
  reviewer: id.optional(),
  selections: z
    .array(
      z.strictObject({
        index: z.number().int().min(0).max(249),
        subjectId: id.optional(),
        objectId: id.optional(),
        validFrom: date.optional(),
        validTo: date.nullable().optional(),
      }),
    )
    .min(1)
    .max(250)
    .optional(),
});
export const extractionSchema = z.strictObject({ text: z.string().min(1).max(60_000) });
export const replaySchema = z.strictObject({ ...operation, observation: z.string().regex(/^[0-9a-f]{64}$/) });
const scope = scopeId.default("public");
export const discoverSchema = z.strictObject({ scope, predicate: id.optional(), k: revision.optional() });
export const monitorSchema = discoverSchema.extend({ predicate: id });
export const exploreSchema = discoverSchema.extend({
  query: z.string().trim().min(1).max(512).optional(),
  subject: id.optional(),
  at: date.optional(),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(250).default(50),
});
export const alignSchema = z.strictObject({
  scope,
  predicate: id,
  useModel: z.boolean().default(false),
  useEmbeddings: z.boolean().default(false),
});
export const rollbackSchema = z.strictObject({
  ...operation,
  promotion: revision.positive(),
  reviewer: id,
  reason: z.string().trim().min(1).max(1000),
});
export type Rollback = z.infer<typeof rollbackSchema>;
export const evaluationSchema = z.strictObject({
  ...operation,
  scope,
  predicate: id,
  reviewer: id,
  dataset: id,
  labels: z
    .array(z.strictObject({ observation: replaySchema.shape.observation, correct: z.boolean() }))
    .max(250),
});
export type Evaluation = z.infer<typeof evaluationSchema>;
export type Publication = z.infer<typeof publishSchema>;
export const viewSchema = z.strictObject({
  k: revision.optional(),
  asOf: date.optional(),
  conservative: z.boolean().default(false),
  at: date.optional(),
  from: date.optional(),
  to: date.optional(),
  throughout: z.boolean().default(false),
  subject: id.optional(),
  predicate: id.optional(),
  limit: z.number().int().min(1).max(500).default(50),
});
export const schemaViewRequest = z.strictObject({
  at: date,
  k: revision.optional(),
  entities: z.array(id).max(1000),
});
const filters = {
  allow: z.array(id).min(1).max(32).optional(),
  deny: z.array(id).max(32).optional(),
};
export const expandSchema = z.strictObject({
  hops: z.union([z.literal(1), z.literal(2)]),
  seeds: z.number().int().min(1).max(8).default(3),
  fanout: z.number().int().min(1).max(16).default(6),
  ...filters,
});
export const querySchema = viewSchema
  .extend({
    expand: expandSchema.optional(),
    plan: z.enum(["exact", "history", "dual"]).optional(),
    budget: z.enum(["fixed", "adaptive"]).optional(),
    candidates: z.number().int().min(1).max(1024).optional(),
    query: z.string().trim().min(1).max(2000).optional(),
    semantic: z.enum(["off", "auto", "strict"]).default("auto"),
    prefix: z.number().int().min(0).max(65536).default(0),
  })
  .refine(
    (q) => !q.expand || (q.query && !q.subject && !q.predicate && !q.throughout),
    "Expansion requires query text without subject, predicate or throughout",
  );
export const resolveEntitySchema = viewSchema
  .omit({ subject: true, predicate: true, throughout: true })
  .extend({
    mention: id.optional(),
    external: z.strictObject({ namespace: id, key: id }).optional(),
    type: id.optional(),
    neighbor: z.strictObject({ predicate: id, direction: z.enum(["in", "out"]), entity: id }).optional(),
  })
  .refine((q) => q.mention || q.external, "Supply a mention or external key");
export const diffSchema = viewSchema
  .omit({ k: true, asOf: true, conservative: true, throughout: true })
  .extend({
    before: revision,
    after: revision,
  });
export const pathSchema = viewSchema
  .omit({ subject: true, predicate: true, throughout: true })
  .extend({
    start: id,
    end: id.optional(),
    steps: z
      .array(z.strictObject({ predicate: id, direction: z.enum(["in", "out"]) }))
      .min(1)
      .max(8)
      .optional(),
    maxHops: z.number().int().min(1).max(8).optional(),
    direction: z.enum(["both", "in", "out"]).optional(),
    ...filters,
  })
  .refine(
    (q) => (q.steps ? !(q.direction || q.maxHops || q.allow || q.deny) : Boolean(q.end)),
    "Supply ordered steps alone or an end for shortest path search",
  );
export type View = z.infer<typeof viewSchema>;
export function interval(q: Omit<View, "throughout">, now = Date.now()) {
  check(q.k === undefined || !q.asOf, "Use one knowledge coordinate");
  check(!(q.at && (q.from || q.to)) && Boolean(q.from) === Boolean(q.to), "Use at or both from and to");
  const from = q.from ? Date.parse(q.from) : q.at ? Date.parse(q.at) : now;
  const to = q.to ? Date.parse(q.to) : from + (q.at?.length === 10 ? 86_400_000 : 1);
  check(from < to, "Empty valid interval");
  return { from, to };
}

export function vocabulary(catalog: Catalog) {
  const lookup = new Map<string, Catalog["predicates"][number]>();
  for (const p of catalog.predicates) {
    check(!p.unit || p.kind === "number", "Units require a numeric predicate");
    for (const name of [p.id, ...p.aliases, ...(p.inverse ? [p.inverse] : [])]) {
      check(!lookup.has(name), "Duplicate predicate ID or alias: " + name);
      lookup.set(name, p);
    }
  }
  const mapped = new Set<string>();
  for (const mapping of catalog.crosswalks ?? []) {
    check(!lookup.has(mapping.predicate) && !mapped.has(mapping.predicate), "Crosswalk name collision");
    mapped.add(mapping.predicate);
    for (const rule of mapping.rules) {
      check(lookup.get(rule.target)?.id === rule.target, "Missing canonical crosswalk target");
    }
    if (mapping.rules.length === 1) lookup.set(mapping.predicate, lookup.get(mapping.rules[0]!.target)!);
  }
  return lookup;
}
export function validateRelease(previous: Catalog, next: Catalog, reviewedCrosswalk = false) {
  check(
    reviewedCrosswalk || digest(previous.crosswalks ?? []) === digest(next.crosswalks ?? []),
    "Crosswalks require a reviewed apply operation",
  );
  const lookup = vocabulary(next);
  validateOntology(previous, next);
  check(
    next.mode !== "fixed" || !next.governance?.automatic,
    "Fixed catalogs cannot enable automatic promotion",
  );
  for (const p of previous.predicates) {
    const replacement = lookup.get(p.id);
    check(
      replacement?.id === p.id &&
        replacement.kind === p.kind &&
        replacement.cardinality === p.cardinality &&
        replacement.unit === p.unit &&
        replacement.domain === p.domain &&
        replacement.range === p.range &&
        replacement.inverse === p.inverse &&
        JSON.stringify(qualifierSignature(replacement)) === JSON.stringify(qualifierSignature(p)),
      "Existing IDs must retain their value type, unit and cardinality. Use a new ID for a new meaning.",
    );
  }
}

export function interpret(
  input: Publication & { replayOf?: string; documents?: NonNullable<Evidence["document"]>[] },
  catalog: Catalog,
  release: number,
  offset = 0,
) {
  const { source, scope, authority, operation } = input;
  const lookup = vocabulary(catalog);
  const fingerprint = createHash("sha256").update(source.text, "utf8").digest("hex");
  const sourceKey = digest([scope, source.id, source.revision]);
  const changes: Change[] = [];
  const observations = input.claims.map((claim, index) => {
    const { start, end, negative, action, qualifiers } = claim;
    let { subject, value } = claim;
    const from = Date.parse(claim.validFrom);
    const to = claim.validTo ? Date.parse(claim.validTo) : OPEN;
    check(from < to, "Empty valid interval");
    check(
      start < end && end <= source.text.length && end - start <= 4096 && source.text.slice(start, end).trim(),
      "Invalid evidence span",
    );
    const quote = source.text.slice(start, end);
    const uid = digest([operation, index + offset]);
    const kind = "entity" in value ? "entity" : typeof value.scalar;
    const mapping = catalog.crosswalks?.find((m) => m.predicate === claim.predicate);
    const target = mapping ? ruleTarget(mapping, kind, qualifiers) : claim.predicate;
    const p = target ? lookup.get(target) : undefined;
    let reason: string | undefined;
    if (!p) reason = mapping ? "No matching crosswalk rule" : "Unknown predicate";
    else if (p.kind !== kind) reason = "Expected " + p.kind;
    else reason = qualifierError(p, qualifiers);
    const disposition = !reason
      ? "accepted"
      : !p && !mapping && catalog.mode !== "fixed"
        ? "provisional"
        : "quarantined";
    if (p && !reason) {
      if (p.inverse === claim.predicate && "entity" in value) {
        [subject, value] = [value.entity, { entity: subject }];
      }
      const base = [subject, p.id, qualifiers];
      const slot = digest(p.cardinality === "one" ? base : [...base, value]);
      const fact = digest([...base, value, negative]);
      const text = [
        subject,
        negative ? "NOT" : "",
        p.id,
        p.description,
        "entity" in value ? value.entity : String(value.scalar),
        ...Object.entries(qualifiers).sort().flat(),
        quote,
      ]
        .filter(Boolean)
        .join(" ");
      changes.push({
        subject,
        predicate: p.id,
        value,
        qualifiers,
        negative,
        action,
        scope,
        authority,
        from,
        to,
        slot,
        fact,
        catalog: release,
        text,
        evidence: [
          {
            observation: uid,
            source: source.id,
            revision: source.revision,
            document: input.documents?.[index],
            digest: fingerprint,
            start,
            end,
            quote,
          },
        ],
      });
    }
    return {
      uid,
      scope,
      disposition,
      reason,
      claim,
      sourceKey,
      sourceId: source.id,
      fingerprint,
      family: source.family,
      kind,
      authority,
      release,
      quote,
      replayOf: input.replayOf,
      document: input.documents?.[index],
      subjects: source.subjects,
    };
  });
  return { changes, observations, sourceKey, fingerprint };
}
