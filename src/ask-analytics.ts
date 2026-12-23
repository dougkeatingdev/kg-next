import { z } from "zod";
import type { AskInput, AskPlan, PlanInput } from "./ask-contracts";
import { localPlan } from "./ask-local";
import { check } from "./contracts";
import { present, rankEvidence } from "./ask-evidence";
import type { Collected } from "./ask-retrieval";

export type Analysis =
  | { kind: "count" }
  | { kind: "timeline"; owner?: string }
  | { kind: "compare"; dates: [string, string] }
  | { kind: "connection"; end: string };
type Parsed = { plan: AskPlan; analysis?: Analysis };
const day = 86400000;
const date = (n: number) => new Date(n).toISOString().slice(0, 10);

function relative(today: string, phrase: string) {
  const start = Date.parse(today);
  const d = new Date(start);
  if (phrase === "yesterday") return { at: date(start - day) };
  if (phrase === "last week") {
    const monday = start - ((d.getUTCDay() + 6) % 7) * day;
    return { from: date(monday - 7 * day), to: date(monday) };
  }
  d.setUTCDate(1);
  if (phrase === "last year") d.setUTCMonth(0);
  const to = date(d.getTime());
  d.setUTCMonth(d.getUTCMonth() - (phrase === "last year" ? 12 : 1));
  return { from: date(d.getTime()), to };
}

const normalized = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[_\s-]+/g, " ");
function property(request: PlanInput, raw: string) {
  const target = normalized(raw);
  const matches = request.predicates.filter((p) =>
    [p.id, ...p.aliases].some((a) => normalized(a) === target),
  );
  return matches.length === 1 ? matches[0]!.id : undefined;
}

// Interpret only explicit forms. Unrecognized ordinary questions continue to
// the existing planner. Neither a model response nor context can supply K.
export function analyticalPlan(q: AskInput, request: PlanInput): Parsed | undefined {
  const local = (question: string) => localPlan({ ...request, question });
  const clarify = () => ({ plan: local("") });
  let text = request.question
    .trim()
    .replace(/[?.!]+$/, "")
    .replace(/\s+/g, " ")
    .replace(
      /\b(?:as of|as known at) \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)(?=$|[ ,])/gi,
      "",
    )
    .replace(/^[, ]+|[, ]+$/g, "");
  const structured = q.analytics;
  let analysis: Analysis | undefined =
    structured &&
    (structured.kind === "compare"
      ? { kind: "compare", dates: structured.dates }
      : { kind: structured.kind });
  const compare =
    /^compare (.+?) (?:on |between )?(\d{4}-\d\d-\d\d) (?:and|with|vs\.?|to) (?:on )?(\d{4}-\d\d-\d\d)$/i.exec(
      text,
    );
  if (compare) {
    const dates: [string, string] = [compare[2]!, compare[3]!];
    if (!dates.every((d) => z.iso.date().safeParse(d).success)) return clarify();
    check(
      !structured || (structured.kind === "compare" && structured.dates.join() === dates.join()),
      "Conflicting comparison",
    );
    analysis = { kind: "compare", dates };
    text = compare[1]!;
  }
  let bounds: { at?: string; from?: string; to?: string } | undefined;
  const between = /\bbetween (\d{4}-\d\d-\d\d) and (\d{4}-\d\d-\d\d)\b/i.exec(text);
  const period = /\b(yesterday|last (?:week|month|year))\b/i.exec(text);
  const suffix = /(?:^| )(?:on )?(?:today|\d{4}-\d\d-\d\d)$|(?:^| )(?:in|during) [a-z]+ \d{4}$/i.exec(text);
  if (between) {
    const from = between[1]!,
      to = between[2]!;
    if (!z.iso.date().safeParse(from).success || !z.iso.date().safeParse(to).success || from >= to)
      return clarify();
    bounds = { from, to };
  } else if (period) bounds = relative(request.today, period[1]!.toLowerCase());
  else if (suffix) {
    const time = local("Find anchor " + suffix[0]!.trim());
    if (time.at) bounds = { at: time.at };
    else if (time.from && time.to) bounds = { from: time.from, to: time.to };
  }
  const cue = between ?? period ?? suffix;
  if (bounds && cue)
    text = text
      .replace(cue[0], " ")
      .replace(/^[, ]+|[, ]+$/g, "")
      .trim();

  const connection = /^how (?:are|were) (.+?) and (.+?) connected$/i.exec(text);
  const count = /^(?:how many|count) (.+)$/i.exec(text);
  const owned = /^when did (.+?) own (.+)$/i.exec(text);
  const changes = /^when did (?:the )?(.+?) change$/i.exec(text);
  const timeline =
    changes ??
    /^(?:(?:show (?:me )?(?:the )?)?timeline (?:of |for )?|when (?:was|is) (?:the )?)(.+)$/i.exec(text);
  const follow = /^(?:(?:what|how) about|and)(?: (.*))?$/i.exec(text);
  if (
    !structured &&
    !analysis &&
    !connection &&
    !count &&
    !owned &&
    !timeline &&
    !follow &&
    !between &&
    !period &&
    !q.context
  )
    return;
  if (!structured && !analysis && /^compare\b/i.test(text)) return clarify();
  // A leftover date or unsupported qualifier must never be interpreted as
  // part of an entity name and turn an invalid question into a count of zero.
  if (
    (structured || count || timeline || follow || connection || compare || owned) &&
    /\b(?:before|after|since|until|between|during|yesterday|today|last|next|ago|tomorrow|\d{4}-\d\d-\d\d)\b/i.test(
      text,
    )
  )
    return clarify();

  let plan: AskPlan = local("");
  const anchor = structured?.entity ?? q.context?.entity;
  const resolve = (name?: string) =>
    name && /^(?:it|them|they|that|he|she|him|her)$/i.test(name) ? anchor : name;
  const selector = structured && property(request, structured.predicate);
  const mismatch = "The question and analytics specify different selectors";
  if (structured) {
    check(selector, "Unknown analytic predicate");
    const kind = compare
      ? "compare"
      : count
        ? "count"
        : owned || timeline
          ? "timeline"
          : connection
            ? "connection"
            : undefined;
    check(!kind || structured.kind === kind, "The question and analytics specify different operations");
  }
  function lookup(entity: string | undefined, predicate: string) {
    const name = property(request, predicate);
    if (structured) check(entity === structured.entity && name === selector, mismatch);
    if (!name || !entity || entity.length > 256) return;
    plan = { ...plan, intent: "lookup", mention: entity, steps: [{ predicate: name, direction: "out" }] };
  }
  if (owned) {
    const owner = resolve(owned[1]);
    if (!owner || owner.length > 256 || /\b(?:and|or)\b/i.test(owner)) return clarify();
    analysis = { kind: "timeline", owner };
    lookup(resolve(owned[2]), "owner");
  } else if (connection) {
    const start = resolve(connection[1]),
      end = resolve(connection[2]);
    if (!start || !end || [start, end].some((v) => v.length > 256 || /\band\b|\d{4}-\d\d-\d\d/i.test(v)))
      return clarify();
    analysis = { kind: "connection", end };
    plan = { ...plan, intent: "path", mention: start };
  } else if (count || timeline || compare) {
    if (!analysis) analysis = { kind: count ? "count" : "timeline" };
    const body = (count?.[1] ?? timeline?.[1] ?? text).replace(/^the /i, "");
    const have = /^(.+?) (?:does|did|do) (.+?) have$/i.exec(body);
    const of = /^(.+?) (?:of|for) (.+)$/i.exec(body);
    const possessive = /^(.+?)['\u2019]s (.+)$/i.exec(body);
    const explicit = have?.[2] ?? of?.[2] ?? possessive?.[1];
    const entity = resolve(explicit ?? anchor);
    const raw = have?.[1] ?? of?.[1] ?? possessive?.[2] ?? body;
    const predicate = property(request, raw) ?? property(request, raw.replace(/s$/i, ""));
    if (entity && !/\b(?:and|or)\b|[,;]/i.test(entity))
      lookup(entity, predicate ?? (!explicit && selector ? selector : raw));
  } else if (structured) {
    const explicit = local(text);
    if (explicit.mention)
      check(
        resolve(explicit.mention) === structured.entity &&
          explicit.steps.length === 1 &&
          explicit.steps[0]!.direction === "out" &&
          explicit.steps[0]!.predicate === selector,
        mismatch,
      );
    lookup(structured.entity, structured.predicate);
  } else if (follow && q.context) {
    const target = follow[1]?.trim();
    const predicate = target && property(request, target);
    const entity = predicate ? q.context.entity : resolve(target || q.context.entity);
    if (entity && (predicate || q.context.predicate)) lookup(entity, predicate || q.context.predicate!);
  } else {
    plan = local(text);
    if (plan.mention) {
      const mention = resolve(plan.mention);
      if (!mention) return clarify();
      plan.mention = mention;
    }
  }
  if (plan.intent === "clarify") return clarify();
  if (bounds && (plan.at || plan.from || plan.to)) return clarify();
  if (analysis?.kind === "compare") {
    const [a, b] = analysis.dates;
    check(a < b && b < "9999-12-31", "Comparison requires two increasing dates before 9999-12-31");
    check(!(q.at || q.from || q.to || bounds), "Use only the two comparison dates");
    bounds = { from: a, to: date(Date.parse(b) + day) };
  }
  if (!bounds && !plan.at && !plan.from && !q.at && !q.from) {
    if (q.context?.at || q.context?.from) bounds = q.context;
    else if (analysis?.kind === "timeline") bounds = { from: "0001-01-01", to: "9999-12-31" };
  }
  if (bounds) {
    plan.at = bounds.at ?? null;
    plan.from = bounds.from ?? null;
    plan.to = bounds.to ?? null;
  }
  return { plan, analysis };
}

export function analyticAnswer(
  analysis: Analysis,
  evidence: Collected,
  range: { from: number; to: number },
  limit: number,
  gap: boolean,
) {
  const rows = rankEvidence(evidence.candidates, range)
    .filter((c) => {
      if (analysis.kind !== "timeline" || !analysis.owner) return true;
      const { value, negative } = c.edges[0]!.version;
      return !negative && "entity" in value && value.entity === analysis.owner;
    })
    .sort((a, b) => a.from - b.from);
  const partial = evidence.partial || gap || rows.length > limit;
  const status = partial ? "partial" : rows.length || analysis.kind === "count" ? "answered" : "insufficient";
  const result = present(status, rows.slice(0, limit), range);
  const metadata: { kind: Analysis["kind"]; count?: number } = { kind: analysis.kind };
  let explanation = "";
  if (!partial && analysis.kind === "count") {
    metadata.count = new Set(
      rows.flatMap((c) => c.edges.filter((e) => !e.version.negative).map((e) => e.version.fact)),
    ).size;
    explanation = `The authorized view contains ${metadata.count} distinct positive ${metadata.count === 1 ? "fact" : "facts"}.`;
  } else if (!partial && analysis.kind === "compare" && rows.length) {
    const [a, b] = analysis.dates;
    const values = (d: string) =>
      new Set(
        rows
          .filter((c) => c.from >= Date.parse(d) && c.from < Date.parse(d) + day)
          .map((c) => c.edges[0]!.version.fact),
      );
    const before = values(a),
      after = values(b);
    explanation =
      !before.size || !after.size
        ? `No evidence for ${before.size ? b : a}. A change cannot be established.`
        : `The recorded facts ${before.size === after.size && [...before].every((f) => after.has(f)) ? "match" : "differ"} on ${a} and ${b}.`;
  }
  return { ...result, analytics: metadata, answer: [explanation, result.answer].filter(Boolean).join("\n") };
}
