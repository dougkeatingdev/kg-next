import { z } from "zod";
import { expandSchema, viewSchema } from "./contracts";

// The model can name a catalog predicate or a text search. It has no tool,
// scope, revision, query language, or publication fields.
const label = z.string().trim().min(1).max(256);
export const askPlanSchema = z.strictObject({
  intent: z.enum(["lookup", "path", "search", "clarify"]),
  mention: label.nullable(),
  steps: z.array(z.strictObject({ predicate: label, direction: z.enum(["in", "out"]) })).max(4),
  terms: z.array(z.string().trim().min(1).max(512)).max(3),
  at: z.string().max(40).nullable(),
  from: z.string().max(40).nullable(),
  to: z.string().max(40).nullable(),
  asOf: z.string().max(40).nullable(),
});
export const synthesisSchema = z.strictObject({
  decision: z.enum(["answer", "insufficient", "ambiguous"]),
  ids: z.array(z.string().min(1).max(32)).max(12),
});
const anchor = { entity: label, predicate: label };
const dates = z.tuple([z.iso.date(), z.iso.date()]);
const analytics = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("count"), ...anchor }),
  z.strictObject({ kind: z.literal("timeline"), ...anchor }),
  z.strictObject({ kind: z.literal("compare"), ...anchor, dates }),
]);
const context = viewSchema
  .pick({ at: true, from: true, to: true })
  .extend({ entity: label.optional(), predicate: label.optional() })
  .refine((c) => !c.at || !(c.from || c.to))
  .refine((c) => Boolean(c.from) === Boolean(c.to) && (!c.from || Date.parse(c.from) < Date.parse(c.to!)));
export const askSchema = viewSchema
  .omit({ subject: true, predicate: true, throughout: true, limit: true })
  .extend({
    question: z.string().trim().min(1).max(2000),
    expand: expandSchema.optional(),
    analytics: analytics.optional(),
    context: context.optional(),
    useModel: z.boolean().default(false),
    rerank: z.boolean().optional(),
    decision: z.enum(["off", "shadow", "gate"]).optional(),
    semantic: z.enum(["off", "auto", "strict"]).default("off"),
    budget: z.enum(["fixed", "adaptive"]).optional(),
    limit: z.number().int().min(1).max(12).default(6),
  });
export type AskInput = z.infer<typeof askSchema>;
export type AskPlan = z.infer<typeof askPlanSchema>;
export type Synthesis = z.infer<typeof synthesisSchema>;
export type PlanInput = {
  question: string;
  today: string;
  predicates: { id: string; aliases: string[]; kind?: string }[];
};
export type AskUsage = { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
export type AskModel = {
  plan(input: PlanInput): Promise<{ output: AskPlan; usage: AskUsage }>;
  synthesize(input: {
    question: string;
    candidates: { id: string; text: string }[];
  }): Promise<{ output: Synthesis; usage: AskUsage }>;
};
