import { check } from "./contracts";
import type { IdentityProof, Segment, Version } from "./types";

export type Candidate = {
  edges: Segment[];
  links: IdentityProof[];
  from: number;
  to: number;
  relevance: number;
};

export type AnswerStatus = "answered" | "ambiguous" | "conflict" | "insufficient" | "partial";
type Citation = {
  id: number;
  kind: "fact" | "identity";
  from: number;
  to: number;
  scope: string;
  assertion: string;
  subject: string;
  predicate: string;
  value: Version["value"];
  qualifiers: Record<string, string>;
  negative: boolean;
  disputed: boolean;
  source: string;
  revision: string;
  digest: string;
  start: number;
  end: number;
  quote: string;
};

const day = 86_400_000;
const verbs = new Map([
  ["employer", "works for"],
  ["reports to", "reports to"],
  ["located in", "is located in"],
  ["responsible for", "is responsible for"],
  ["owns", "owns"],
  ["works at", "works at"],
]);
function time(n: number) {
  const iso = new Date(n).toISOString();
  return n % day ? iso : iso.slice(0, 10);
}

function sentence(v: Version) {
  const value = "entity" in v.value ? v.value.entity : String(v.value.scalar);
  const q = Object.entries(v.qualifiers)
    .map(([k, x]) => k + "=" + x)
    .join(", ");
  const tail = (q ? " (" + q + ")" : "") + ".";
  const property = v.predicate.replaceAll("_", " ");
  const verb = verbs.get(property);
  if (verb && !v.negative) return `${v.subject} ${verb} ${value}${tail}`;
  return `The ${property} of ${v.subject} is ${v.negative ? "not " : ""}${value}${tail}`;
}

// Every candidate is a whole statement or an entire path with a common
// valid interval. The selector can never separate a conclusion from its proof.
function period(c: Candidate, range: { from: number; to: number }) {
  if (c.from === range.from && c.to === range.to) return "";
  if (c.from % day === 0 && c.to % day === 0) {
    return c.to - c.from === day ? `${time(c.from)} — ` : `${time(c.from)} through ${time(c.to - day)} — `;
  }
  return `${time(c.from)} until ${time(c.to)} (exclusive) — `;
}
export function describe(c: Candidate, range: { from: number; to: number }) {
  return period(c, range) + c.edges.map((s) => sentence(s.version)).join(" ");
}

export function rankEvidence(rows: Candidate[], range: { from: number; to: number }) {
  const ranked = rows
    .map((c) => {
      const authority = Math.min(...c.edges.map((e) => e.version.authority));
      const coverage = (c.to - c.from) / (range.to - range.from);
      const support = new Set(c.edges.flatMap((e) => e.version.evidence.map((p) => p.digest))).size;
      const key = JSON.stringify([c.from, c.to, c.edges.map((e) => e.version.fact)]);
      return { c, authority, coverage, support, key };
    })
    .sort(
      (a, b) =>
        b.c.relevance - a.c.relevance ||
        b.authority - a.authority ||
        b.coverage - a.coverage ||
        b.support - a.support ||
        a.c.from - b.c.from ||
        a.key.localeCompare(b.key),
    );
  const unique = new Map<string, Candidate>();
  for (const r of ranked) if (!unique.has(r.key)) unique.set(r.key, r.c);
  return [...unique.values()];
}

export function present(status: AnswerStatus, selected: Candidate[], range: { from: number; to: number }) {
  const citations: Citation[] = [];
  const seen = new Map<string, number>();
  const claims = selected.flatMap((c, pathIndex) => {
    function cite(v: IdentityProof, kind: Citation["kind"], negative = false, disputed = false) {
      // One immutable witness per supporting assertion. Never serialize
      // internal document IDs, reviewers, raw drafts or knowledge boundaries.
      const source = v.evidence[0];
      check(source && source.end - source.start === source.quote.length, "Missing source span", 500);
      const key = JSON.stringify([v.id, source.observation, c.from, c.to]);
      let id = seen.get(key);
      if (!id) {
        check(citations.length < 128, "Narrow the question to reduce the evidence set", 413);
        id = citations.length + 1;
        const { scope, subject, predicate, value, qualifiers } = v;
        const { revision, digest, start, end, quote } = source;
        citations.push({
          id,
          kind,
          scope,
          assertion: v.id,
          subject,
          predicate,
          value,
          qualifiers,
          from: c.from,
          to: c.to,
          negative,
          disputed,
          source: source.source,
          revision,
          digest,
          start,
          end,
          quote,
        });
        seen.set(key, id);
      }
      return id;
    }
    return c.edges.map((edge, i) => {
      const refs = new Set([cite(edge.version, "fact", edge.version.negative, edge.disputed)]);
      for (const link of edge.version.identity?.links ?? []) refs.add(cite(link, "identity"));
      if (!i) for (const link of c.links) refs.add(cite(link, "identity"));
      return {
        text: sentence(edge.version),
        pathIndex,
        from: c.from,
        to: c.to,
        disputed: edge.disputed,
        citationIds: [...refs],
      };
    });
  });
  const intro = {
    answered: "",
    ambiguous: "Please specify the entity, relationship or time period more precisely.",
    conflict: "The sources disagree. I can’t determine a single answer.",
    insufficient: "I could not establish an answer from the available evidence.",
    partial: "The evidence is incomplete. Only verified results are shown.",
  }[status];
  const groups = Map.groupBy(claims, (c) => c.pathIndex);
  const lines = selected.map(
    (c, i) =>
      period(c, range) +
      groups
        .get(i)!
        .map((claim) => claim.text + " " + claim.citationIds.map((id) => "[" + id + "]").join(" "))
        .join(" "),
  );
  const answer = [intro, ...lines].filter(Boolean).join("\n");
  return { status, answer, claims, citations };
}
