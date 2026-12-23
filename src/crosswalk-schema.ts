import { z } from "zod";

const id = z.string().trim().min(1).max(256);
const revision = z.number().int().nonnegative();
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
const rule = z.strictObject({
  target: id,
  kind: z.enum(["number", "string", "boolean", "entity"]).optional(),
  unit: id.optional(),
  qualifiers: z
    .record(id, id)
    .refine((v) => Object.keys(v).length <= 32 && !Object.hasOwn(v, "unit"), "Use the separate unit field")
    .optional(),
});
const plan = z.strictObject({ predicate: id, rules: z.array(rule).min(1).max(32) });
export const storedCrosswalk = plan.extend({
  snapshot: revision,
  fingerprint,
  cursor: revision,
  total: revision,
});
const request = z.strictObject({ scope: z.literal("public"), snapshot: revision, plan });
export const crosswalkSchema = z.discriminatedUnion("action", [
  request.extend({ action: z.literal("preview") }),
  request.extend({
    action: z.literal("apply"),
    base: revision,
    operation: id,
    reviewer: id,
    reviewed: z.literal(true),
    fingerprint,
    cursor: revision,
  }),
]);
export type CrosswalkRequest = z.infer<typeof crosswalkSchema>;
export type ApplyCrosswalk = Extract<CrosswalkRequest, { action: "apply" }>;

export function ruleTarget(mapping: z.infer<typeof plan>, kind: string, values: Record<string, string>) {
  return mapping.rules.find(
    (rule) =>
      (!rule.kind || rule.kind === kind) &&
      (!rule.unit || rule.unit === values.unit) &&
      Object.entries(rule.qualifiers ?? {}).every(
        ([key, value]) => Object.hasOwn(values, key) && values[key] === value,
      ),
  )?.target;
}
