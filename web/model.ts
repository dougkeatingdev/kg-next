import type { Graph, proof } from "../src/graph";

export type Fact = ReturnType<typeof proof>;
export type Answer = Pick<Awaited<ReturnType<Graph["ask"]>>, "status" | "answer" | "citations" | "choices">;
export type Citation = Answer["citations"][number];
export type Coordinate = { k: number; snapshot?: never } | { snapshot: string; k?: never };
export type Result = Coordinate & {
  graph: string;
  hits: { segments: Fact[] }[];
  disputes: Fact[];
  historicalGap: boolean;
  truncated: boolean;
};

export type Connection = { token: string; scopes: string } | null;

export async function post<T>(
  connection: Connection,
  method: "query" | "ask" | "schema/view",
  payload: object,
  signal?: AbortSignal,
): Promise<T> {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (connection) {
    headers.set("Authorization", "Bearer " + connection.token);
    if (connection.scopes) headers.set("X-KG-Scopes", connection.scopes);
  }
  const response = await fetch((connection ? "/v1/" : "/sample/") + method, {
    method: "POST",
    headers,
    signal,
    body: JSON.stringify(method === "schema/view" ? payload : { semantic: "off", ...payload }),
  });
  const body = await response.json();
  if (!response.ok) {
    if (response.status === 401) throw new Error("Check your access token and reconnect.");
    if (body.error === "The question and request specify different valid times")
      throw new Error("Change the graph date to match the question, or ask without a date.");
    throw new Error(body.error || "The graph could not process your request.");
  }
  return body as T;
}

export function coordinate(result: Result): Coordinate {
  return result.k === undefined ? { snapshot: result.snapshot } : { k: result.k };
}

export function factKey(f: Fact) {
  return JSON.stringify([f.id, f.from, f.to, f.subject, f.value]);
}
export const objectName = (f: Fact) => ("entity" in f.value ? f.value.entity : String(f.value.scalar));

export function unpack(result: Result) {
  // Disputes can include competing evidence outside the ranked hits.
  const facts = [...result.hits.flatMap((hit) => hit.segments), ...result.disputes];
  return Array.from(new Map(facts.map((f) => [factKey(f), f])).values());
}

const verbs = new Map(
  Object.entries({
    owner: "owned by",
    location: "located at",
    maintainer: "maintained by",
    component: "contains",
    operator: "operates",
    employer: "works for",
    manager: "manages",
    supplier: "supplies",
    origin: "made at",
    signal: "feeds",
  }),
);

export function relation(f: Fact, sample: boolean) {
  const label = (sample && verbs.get(f.predicate)) || f.predicate.replaceAll("_", " ");
  return (f.negative ? "not " : "") + label;
}

export function filterFacts(facts: Fact[], text: string, hidden: Set<string>, sample: boolean) {
  const needle = text.toLowerCase().trim();
  return facts.filter(
    (f) =>
      !hidden.has(f.predicate) &&
      (!needle ||
        [f.subject, objectName(f), f.predicate, relation(f, sample), ...f.evidence.map((e) => e.source)].some(
          (label) => label.toLowerCase().includes(needle),
        )),
  );
}

export function network(facts: Fact[]) {
  const ids = new Set<string>();
  const links: { source: string; target: string; fact: Fact }[] = [];
  let limited = false;
  for (const fact of facts) {
    const source = fact.subject;
    const target = "entity" in fact.value ? fact.value.entity : undefined;
    const needed = Number(!ids.has(source)) + Number(!!target && target !== source && !ids.has(target));
    if (ids.size + needed > 60 || (target && links.length >= 150)) {
      limited = true;
      continue;
    }
    ids.add(source);
    if (target) {
      ids.add(target);
      links.push({ source, target, fact });
    }
  }
  return { ids: [...ids], links, limited };
}

export function prompts(facts: Fact[], sample: boolean) {
  const questions = new Set<string>();
  for (const f of facts) {
    if (f.negative) continue;
    const label = f.predicate.replaceAll("_", " ");
    let question = "What is the " + label + " of " + f.subject + "?";
    if (label === "owner") question = "Who owns " + f.subject + "?";
    if (label === "location") question = "Where is " + f.subject + " located?";
    if (label === "employer") question = "Who does " + f.subject + " work for?";
    questions.add(question);
  }
  const preferred = sample
    ? ["Who owns Machine M-104?", "Where is Machine M-104 located?", "Who does Maya Chen work for?"]
    : [];
  return Array.from(new Set([...preferred.filter((q) => questions.has(q)), ...questions])).slice(0, 3);
}
