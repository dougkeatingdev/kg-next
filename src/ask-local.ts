import type { AskPlan, PlanInput } from "./ask-contracts";

const months = "january february march april may june july august september october november december".split(
  " ",
);
const monthDate = new RegExp(`\\b(?:in|during)\\s+(${months.join("|")})\\s+(\\d{4})\\b`, "gi");
const temporalCue =
  /\b(?:as[- ]of|before|after|between|until|since|through|during|from|last|next|previous|yesterday|tomorrow|earlier|later|recently|currently|now|today|tonight|noon|midnight|ago|weeks?|months?|years?|quarters?|q[1-4]|spring|summer|autumn|winter|fall|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}|\d{1,2}[/:.-]\d{1,2})\b/i;
const monthCue = new RegExp(`\\b(?:${months.join("|")})\\b`, "i");
const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[_\s-]+/g, " ")
    .trim();

function validDate(date: string) {
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}

function empty(): AskPlan {
  return {
    intent: "clarify",
    mention: null,
    steps: [],
    terms: [],
    at: null,
    from: null,
    to: null,
    asOf: null,
  };
}

/** A bounded English grammar. Only explicit catalog matches authorize a traversal. */
export function localPlan({ question, today, predicates }: PlanInput): AskPlan {
  if (question.length > 2000) return empty();
  const plan = empty();
  let validCoordinates = 0;
  let knowledgeCoordinates = 0;
  let text = question
    .trim()
    .replace(/[?.!]+$/, "")
    .replace(/\s+/g, " ");
  text = text.replace(
    /\b(?:as of|as known at) (\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d))(?=$|[ ,])/gi,
    (_, stamp: string) => {
      knowledgeCoordinates++;
      plan.asOf = stamp.toUpperCase();
      return " ";
    },
  );
  text = text.replace(/\b(?:on )?(\d{4}-\d\d-\d\d|today)(?=$|[ ,])/gi, (_, date: string) => {
    validCoordinates++;
    plan.at = date.toLowerCase() === "today" ? today : date;
    return " ";
  });
  text = text.replace(monthDate, (_, month: string, year: string) => {
    validCoordinates++;
    const m = months.indexOf(month.toLowerCase()) + 1;
    plan.from = `${year}-${String(m).padStart(2, "0")}-01`;
    plan.to =
      m === 12
        ? `${String(Number(year) + 1).padStart(4, "0")}-01-01`
        : `${year}-${String(m + 1).padStart(2, "0")}-01`;
    return " ";
  });
  text = text.replace(/\s+/g, " ").replace(/^[, ]+|[, ]+$/g, "");
  if (
    !text ||
    validCoordinates > 1 ||
    knowledgeCoordinates > 1 ||
    (plan.asOf && !validDate(plan.asOf.slice(0, 10))) ||
    (plan.at && !validDate(plan.at)) ||
    (plan.to && !validDate(plan.to)) ||
    temporalCue.test(text) ||
    monthCue.test(text)
  )
    return empty();

  const names = new Map<string, string | null>();
  for (const { id, aliases } of predicates) {
    for (const name of [id, ...aliases]) {
      const key = normalize(name);
      names.set(key, names.has(key) && names.get(key) !== id ? null : id);
    }
  }
  const find = (name: string) => names.get(normalize(name));
  function directed(mention: string, steps: [string | null | undefined, "out" | "in"][]): AskPlan {
    mention = mention.trim();
    if (
      !mention ||
      mention.length > 256 ||
      /\b(?:and|or|which|who|when|where|what)\b|[?,;]/i.test(mention) ||
      /\b(?:on|in|at|to|for)\s/i.test(mention) ||
      steps.length > 4
    )
      return empty();
    for (const [index, [predicate, direction]] of steps.entries()) {
      if (!predicate) return empty();
      const kind = predicates.find((p) => p.id === predicate)?.kind;
      if (kind && kind !== "entity" && (direction === "in" || index !== steps.length - 1)) return empty();
      plan.steps.push({ predicate, direction });
    }
    plan.intent = steps.length === 1 && steps[0]![1] === "out" ? "lookup" : "path";
    plan.mention = mention;
    return plan;
  }

  const ownership = /^who (?:owns|owned) (.+)$/i.exec(text);
  const properties = /^what (?:does|did) (.+) own$/i.exec(text);
  if (properties)
    return directed(properties[1]!, names.has("owns") ? [[find("owns"), "out"]] : [[find("owner"), "in"]]);
  if (ownership) {
    return directed(ownership[1]!, names.has("owner") ? [[find("owner"), "out"]] : [[find("owns"), "in"]]);
  }
  const location = /^where (?:is|was) (.+)['’]s employer located$/i.exec(text);
  if (location)
    return directed(location[1]!, [
      [find("employer"), "out"],
      [find("located in"), "out"],
    ]);
  const site = /^where (?:is|was) (.+) located$/i.exec(text);
  if (site) return directed(site[1]!, [[find(names.has("location") ? "location" : "located in"), "out"]]);
  const employer = /^who (?:does|did) (.+) work for$/i.exec(text);
  if (employer) return directed(employer[1]!, [[find("employer"), "out"]]);

  const responsibility =
    /^who (?:is|was) responsible for (.+?)(,? and which organization did they report to)?$/i.exec(text);
  if (responsibility) {
    const steps: [string | null | undefined, "out" | "in"][] = [[find("responsible for"), "in"]];
    if (responsibility[2]) steps.push([find("reports to"), "out"]);
    return directed(responsibility[1]!, steps);
  }

  const property = /^(?:what|who) (?:is|was) (?:the )?(.+)$/i.exec(text);
  if (property) {
    const pieces = property[1]!.split(/ of /i);
    if (pieces.length < 2) return empty();
    // Nested properties use a definite article. Keep e.g. "Bank of America" intact.
    const chain = [pieces.shift()!];
    while (pieces.length > 1 && /^the /i.test(pieces[0]!)) {
      if (chain.length === 4) return empty();
      chain.push(pieces.shift()!.slice(4));
    }
    return directed(
      pieces.join(" of "),
      chain.reverse().map((p) => [find(p), "out"]),
    );
  }

  if (
    /^(?:who|what|where|when|which|whose|why|how|is|was|are|were|does|did|do|can|could|should|list|show)\b/i.test(
      text,
    )
  )
    return empty();
  const phrase = text.replace(/^(?:search(?: for)?|find|look up)\s+/i, "").trim();
  if (!phrase || phrase.length > 256 || !/[\p{L}\p{N}]/u.test(phrase)) return empty();
  return { ...plan, intent: "search", terms: [phrase] };
}
