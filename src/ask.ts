import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";
import {
  askPlanSchema,
  askSchema,
  synthesisSchema,
  type AskPlan,
  type AskUsage,
  type AskInput,
} from "./ask-contracts";
import { check, Fault, interval, viewSchema, vocabulary, type Catalog } from "./contracts";
import type { Graph } from "./graph";
import { analyticalPlan, analyticAnswer, type Analysis } from "./ask-analytics";
import { inversePredicate } from "./ontology";
import { localPlan } from "./ask-local";
import { collect, type Collected } from "./ask-retrieval";
import { present, rankEvidence, describe } from "./ask-evidence";

export type AskAccess = { reader?: boolean; authorize?: () => Promise<void> };
type Pinned = {
  meta: {
    graph: string;
    k: number;
    catalog: number;
    from: number;
    to: number;
    historicalGap: boolean;
    uncertainty?: { lower: number; upper: number };
  };
  catalog: Catalog;
};
type Planned = { analysis?: Analysis; plan: AskPlan; from: number; to: number; scalarEnd: boolean };
type Answer = ReturnType<typeof present> & { analytics?: { kind: Analysis["kind"]; count?: number } };
type ModelCall = {
  stage: "plan" | "synthesize" | "rerank" | "decision";
  ms: number;
  usage: AskUsage;
  outcome?: "applied" | "shadow" | "fallback";
  probability?: number;
};
const elapsed = (start: number) => Math.round((performance.now() - start) * 100) / 100;
function validPlan(plan: AskPlan, catalog: Catalog, question: string) {
  const fields = vocabulary(catalog);
  const directed = plan.intent === "path" || plan.intent === "lookup";
  if (directed) {
    const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, " ");
    check(
      plan.mention && normalize(question).includes(normalize(plan.mention)) && plan.steps.length,
      "Invalid planned entity",
      502,
    );
    if (plan.intent === "lookup")
      check(plan.steps.length === 1 && plan.steps[0]!.direction === "out", "Invalid lookup", 502);
    for (const [i, s] of plan.steps.entries()) {
      const inverse = inversePredicate(catalog, s.predicate);
      if (inverse) s.direction = s.direction === "out" ? "in" : "out";
      const p = fields.get(inverse ?? s.predicate);
      check(
        p && (p.kind === "entity" || (i === plan.steps.length - 1 && s.direction === "out")),
        "Invalid planned relationship",
        502,
      );
      s.predicate = p.id;
    }
    if (plan.steps.length === 1) plan.intent = plan.steps[0]!.direction === "out" ? "lookup" : "path";
    return plan.intent === "path" && fields.get(plan.steps.at(-1)!.predicate)!.kind !== "entity";
  } else {
    check(
      !plan.steps.length && (plan.intent !== "search" || plan.terms.length > 0),
      "Invalid search plan",
      502,
    );
  }
  return false;
}

function validTime(q: AskInput, plan: AskPlan, now: number) {
  const raw = viewSchema.safeParse({
    at: plan.at ?? undefined,
    from: plan.from ?? undefined,
    to: plan.to ?? undefined,
  });
  check(raw.success, "Invalid planned time", 502);
  const explicit = q.at || q.from || q.to;
  const inferred = plan.at || plan.from || plan.to;
  const requested = interval(q, now);
  const proposed = interval(raw.data, now);
  check(
    !explicit || !inferred || (proposed.from === requested.from && proposed.to === requested.to),
    "The question and request specify different valid times",
  );
  return explicit ? requested : proposed;
}

// Mastra orchestrates per-request steps in memory. The authorized graph, the
// grant checker and credentials live only in this closure, outside workflow data.
export async function runAsk(
  graph: Graph,
  input: unknown,
  scopes: string[],
  pin: (q: AskInput) => Promise<Pinned>,
  access: AskAccess = {},
) {
  const started = performance.now(),
    now = Date.now();
  const q = askSchema.parse(input);
  const { askModel: model, askScopes = [] } = graph.config;
  const authorize = async () => {
    await access.authorize?.();
  };
  check(scopes.length, "Scope unavailable", 403);
  const gate = q.decision === "gate";
  const policy = graph.config.calibration?.sufficient;
  if (q.useModel || q.semantic !== "off" || q.rerank || gate || q.decision === "shadow") {
    check(
      scopes.every((s) => askScopes.includes(s)),
      "Ask provider disabled for these scopes",
      403,
    );
  }
  check(!q.useModel || model, "Question model unavailable", 503);
  check(!q.rerank || graph.config.reranker, "Reranker unavailable", 503);
  check(!gate || policy, "Sufficiency calibration unavailable", 503);
  check((!gate && q.decision !== "shadow") || graph.config.decisionModel, "Decision model unavailable", 503);
  // Pin before planning so a slow request cannot mix catalog generations.
  // A reader's only knowledge coordinate is its server-decoded snapshot.
  const cutoffs = [
    ...q.question.matchAll(
      /\b(?:as of|as known at)\s+(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d))(?=$|[\s.,?!])/gi,
    ),
  ];
  const cutoff = cutoffs[0]?.[1]?.toUpperCase();
  check(!access.reader || (!cutoff && !q.asOf), "Use an authorized snapshot", 403);
  check(
    cutoffs.length <= 1 && (!cutoff || !q.asOf || Date.parse(q.asOf) === Date.parse(cutoff)),
    "Conflicting knowledge cutoffs",
  );
  const pinned = askSchema.parse({ ...q, asOf: cutoff ?? q.asOf });
  interval(pinned, now);
  const { meta, catalog } = await pin(pinned);
  const calls: ModelCall[] = [];
  const steps: { stage: string; ms: number }[] = [{ stage: "pin", ms: elapsed(started) }];
  let embeddings = 0;
  async function call<T>(stage: ModelCall["stage"], request: () => Promise<{ output: T; usage: AskUsage }>) {
    await authorize();
    const start = performance.now();
    try {
      const { output, usage } = await request();
      calls.push({ stage, ms: elapsed(start), usage });
      return output;
    } catch {
      throw new Fault(502, "Question model request failed");
    }
  }
  async function planQuestion(): Promise<Planned> {
    const reviewed = Map.groupBy(
      (catalog.crosswalks ?? []).filter((mapping) => mapping.rules.length === 1),
      (mapping) => mapping.rules[0]!.target,
    );
    const request = {
      question: q.question,
      today: new Date(now).toISOString().slice(0, 10),
      predicates: catalog.predicates.flatMap(({ id, aliases, kind, inverse }) => [
        { id, aliases: [...aliases, ...(reviewed.get(id) ?? []).map((mapping) => mapping.predicate)], kind },
        ...(inverse ? [{ id: inverse, aliases: [], kind }] : []),
      ]),
    };
    const parsedLocal = analyticalPlan(q, request);
    if (parsedLocal) {
      const { plan, analysis } = parsedLocal;
      const scalarEnd =
        analysis?.kind === "connection"
          ? false
          : validPlan(plan, catalog, [q.question, q.context?.entity, q.analytics?.entity].join(" "));
      return { plan, analysis, scalarEnd, ...validTime(q, plan, now) };
    }
    if (q.useModel)
      check(JSON.stringify(request).length <= 64_000, "Catalog too large for question planning", 413);
    const response = q.useModel ? await call("plan", () => model!.plan(request)) : localPlan(request);
    const parsed = askPlanSchema.safeParse(response);
    check(parsed.success, "Invalid question plan", 502);
    const plan = parsed.data;
    check(!plan.asOf || !access.reader, "Use an authorized snapshot", 403);
    check(
      !plan.asOf || Boolean(cutoff && Date.parse(plan.asOf) === Date.parse(cutoff)),
      "Unsupported planned knowledge cutoff",
      502,
    );
    const scalarEnd = validPlan(plan, catalog, q.question);
    return { plan, scalarEnd, ...validTime(q, plan, now) };
  }
  async function answer(planned: Planned, r: Collected): Promise<Answer> {
    const { plan } = planned;
    if (r.ambiguous) return present("ambiguous", [], planned);
    if (r.conflicts.length) {
      // Conflicting alternatives can never be suppressed by an LLM or a limit of one.
      const conflicts = rankEvidence(r.conflicts, planned);
      check(conflicts.length <= 24, "Narrow the question to resolve disputed evidence", 413);
      return present("conflict", conflicts, planned);
    }
    if (planned.analysis) return analyticAnswer(planned.analysis, r, planned, q.limit, meta.historicalGap);
    const rows = rankEvidence(r.candidates, planned);
    const partial = r.partial || meta.historicalGap || rows.length > q.limit;
    if (!rows.length) return present(partial ? "partial" : "insufficient", [], planned);
    // Optional scorers only see authorized, reconciled evidence. A provider
    // failure may degrade ordering, but a failed grant check must abort.
    const failure = (stage: "rerank" | "decision", start: number) =>
      calls.push({
        stage,
        ms: elapsed(start),
        outcome: "fallback",
        usage: { inputTokens: null, outputTokens: null, costUsd: null },
      });
    if (q.rerank && plan.intent === "search") {
      // Exact hits have a full point of priority above the reciprocal ranks.
      const first = rows.findIndex((row) => row.relevance < 1);
      const pool = first < 0 ? [] : rows.slice(first, 12);
      const texts = pool.map((row) => describe(row, planned));
      if (texts.length >= 2 && JSON.stringify(texts).length <= 60_000) {
        await authorize();
        const start = performance.now();
        try {
          const { output, usage } = await graph.config.reranker!(q.question, texts);
          if (
            output.length !== pool.length ||
            new Set(output).size !== pool.length ||
            output.some((i) => !Number.isInteger(i) || !pool[i])
          )
            throw new Error("Invalid ranking");
          rows.splice(first, pool.length, ...output.map((i) => pool[i]!));
          calls.push({ stage: "rerank", ms: elapsed(start), outcome: "applied", usage });
        } catch {
          failure("rerank", start);
        }
      }
    }
    let selected = rows.slice(0, q.limit);
    if (q.useModel) {
      const candidates = rows
        .slice(0, 12)
        .map((row, i) => ({ id: "c" + (i + 1), text: describe(row, planned) }));
      const request = { question: q.question, candidates };
      check(JSON.stringify(request).length <= 64_000, "Narrow the question for synthesis", 413);
      const raw = await call("synthesize", () => model!.synthesize(request));
      const decision = synthesisSchema.safeParse(raw);
      check(decision.success, "Invalid evidence selection", 502);
      const { ids, decision: status } = decision.data;
      const byId = new Map(candidates.map((c, i) => [c.id, rows[i]!]));
      check(
        ids.every((id) => byId.has(id)) &&
          new Set(ids).size === ids.length &&
          (status === "answer") === ids.length > 0,
        "Invalid evidence selection",
        502,
      );
      if (status !== "answer") return present(status, [], planned);
      // A structured lookup or path has a determinate set of alternatives.
      // Selection may order them, but cannot hide a change during the interval.
      const ordered = ids.map((id) => byId.get(id)!);
      if (plan.intent !== "search") ordered.push(...rows.filter((row) => !ordered.includes(row)));
      selected = ordered.slice(0, q.limit);
    }
    if (plan.intent !== "search") selected.sort((a, b) => a.from - b.from);
    // Exact terms and structured answers are determined by the graph.
    const gated = gate && plan.intent === "search" && !rows.some((row) => row.relevance >= 1);
    if (q.decision === "shadow" || gated) {
      const texts = selected.map((row) => describe(row, planned));
      if (texts.length && JSON.stringify(texts).length <= 60_000) {
        await authorize();
        const start = performance.now();
        try {
          const { output, usage } = await graph.config.decisionModel!(q.question, texts);
          if (!Number.isFinite(output) || output < 0 || output > 1) throw new Error("Invalid probability");
          calls.push({
            stage: "decision",
            ms: elapsed(start),
            outcome: gated ? "applied" : "shadow",
            probability: output,
            usage,
          });
          if (gated && output < policy!.threshold) return present("insufficient", [], planned);
        } catch {
          failure("decision", start);
          if (gated) return present("insufficient", [], planned);
        }
      } else if (gated) return present("insufficient", [], planned);
    }
    return present(partial ? "partial" : "answered", selected, planned);
  }

  // Keep failures local to this run. Do not let an engine logger serialize
  // model responses, raw evidence, or user data from an exception.
  let failure: unknown, planned: Planned | undefined, collected: Collected | undefined;
  async function guarded<T>(name: string, fn: () => Promise<T>): Promise<T | null> {
    if (failure) return null;
    const start = performance.now();
    try {
      return await fn();
    } catch (error) {
      failure = error ?? new Fault(500, "Question workflow failed");
      return null;
    } finally {
      steps.push({ stage: name, ms: elapsed(start) });
    }
  }
  const begin = z.object({ question: z.string() });
  const plannedSchema = z
    .object({
      analysis: z.custom<Analysis>().optional(),
      plan: askPlanSchema,
      from: z.number(),
      to: z.number(),
      scalarEnd: z.boolean(),
    })
    .nullable();
  const evidenceSchema = z.custom<Collected>().nullable();
  const outputSchema = z.custom<Answer>().nullable();
  const workflow = createWorkflow({
    id: "kg-ask",
    inputSchema: begin,
    outputSchema,
    options: { shouldPersistSnapshot: () => false },
  })
    .then(
      createStep({
        id: "interpret",
        inputSchema: begin,
        outputSchema: plannedSchema,
        execute: () => guarded("plan", async () => (planned = await planQuestion())),
      }),
    )
    .then(
      createStep({
        id: "retrieve",
        inputSchema: plannedSchema,
        outputSchema: evidenceSchema,
        execute: ({ inputData: p }) =>
          guarded("retrieve", async () => {
            await authorize();
            return (collected = await collect(
              graph,
              q,
              p!.plan,
              scopes,
              {
                k: meta.k,
                from: p!.from,
                to: p!.to,
                scalarEnd: p!.scalarEnd,
                inverse:
                  p!.plan.steps.length === 1 && p!.plan.steps[0]!.direction === "in"
                    ? catalog.predicates.find((item) => item.id === p!.plan.steps[0]!.predicate)?.inverse
                    : undefined,
              },
              async () => {
                await authorize();
                embeddings++;
              },
              Boolean(access.reader && q.k !== undefined),
              p!.analysis,
            ));
          }),
      }),
    )
    .then(
      createStep({
        id: "compose",
        inputSchema: evidenceSchema,
        outputSchema,
        execute: ({ inputData }) => guarded("compose", () => answer(planned!, inputData!)),
      }),
    )
    .commit();
  const run = await workflow.createRun();
  const result = await run.start({ inputData: { question: q.question } });
  if (failure) throw failure;
  check(
    result.status === "success" && result.result && planned && collected,
    "Question workflow failed",
    500,
  );
  await authorize();
  const sum = (key: keyof AskUsage) =>
    calls.some((c) => c.usage[key] === null) ? null : calls.reduce((n, c) => n + c.usage[key]!, 0);
  return {
    ...meta,
    from: planned.from,
    to: planned.to,
    ...result.result,
    choices: collected.choices,
    trace: {
      plan: planned.plan,
      steps,
      reads: collected.reads,
      edgesVisited: collected.visited,
      candidates: collected.candidates.length,
      conflicts: collected.conflicts.length,
      modelCalls: calls,
      embeddingRequests: embeddings,
      usage: {
        inputTokens: sum("inputTokens"),
        outputTokens: sum("outputTokens"),
        costUsd: embeddings ? null : sum("costUsd"),
      },
      ms: elapsed(started),
    },
  };
}
