import type { Analysis } from "./ask-analytics";
import type { Graph } from "./graph";
import type { AskInput, AskPlan } from "./ask-contracts";
import type { IdentityProof, Segment } from "./types";
import type { Candidate } from "./ask-evidence";
import type { Retrieval } from "./retrieval";

type Slice = { from: number; to: number; k: number; scalarEnd: boolean; inverse?: string };
type Anchor = { from: number; to: number; entity: string; links: IdentityProof[] };
type Read = {
  route: "resolve" | "lookup" | "path" | "search";
  count: number;
  retrieval?: Retrieval;
  semanticUsed?: boolean;
  coverage?: string;
};
const cap = 64;
function dates(s: { from: number; to: number }) {
  return { from: new Date(s.from).toISOString(), to: new Date(s.to).toISOString() };
}

export async function collect(
  graph: Graph,
  q: AskInput,
  plan: AskPlan,
  scopes: string[],
  view: Slice,
  beforeEncode: () => Promise<void>,
  readerReplay: boolean,
  analysis?: Analysis,
  progress = { visited: 0 },
) {
  const candidates: Candidate[] = [],
    conflicts: Candidate[] = [],
    reads: Read[] = [];

  const choices = new Set<string>();
  let partial = false,
    ambiguous = false;
  const result = () => ({
    candidates,
    conflicts,
    reads,
    partial,
    ambiguous,
    choices: [...choices].sort(),
    visited: progress.visited,
  });
  function add(row: Candidate) {
    const bucket = row.edges.some((s) => s.disputed) ? conflicts : candidates;
    if (bucket.length < cap) bucket.push(row);
    else partial = true;
  }
  function fact(s: Segment, links: IdentityProof[], relevance = 1) {
    add({ edges: [s], links, from: s.from, to: s.to, relevance });
  }
  const { k } = view;
  if (analysis?.kind === "compare") {
    for (const day of analysis.dates) {
      const from = Date.parse(day);
      const part: ReturnType<typeof result> = await collect(
        graph,
        q,
        plan,
        scopes,
        { ...view, from, to: from + 86400000 },
        beforeEncode,
        readerReplay,
        undefined,
        progress,
      );
      partial ||= part.partial;
      ambiguous ||= part.ambiguous;
      for (const choice of part.choices) choices.add(choice);
      reads.push(...part.reads);
      for (const row of [...part.candidates, ...part.conflicts]) add(row);
    }
    return result();
  }
  if (analysis?.kind === "connection") {
    const links: IdentityProof[] = [];
    async function endpoint(mention: string) {
      const { windows } = await graph.resolveEntity({ mention, k, ...dates(view), limit: 8 }, scopes);
      reads.push({ route: "resolve", count: windows.length });
      if (windows.every((w) => w.status === "unknown")) return mention;
      const first = windows[0]?.candidates[0];
      if (
        !first ||
        windows.some(
          (w) =>
            w.status === "ambiguous" ||
            w.candidates[0]?.entity !== first.entity ||
            w.candidates[0].links.map((l) => l.id).join() !== first.links.map((l) => l.id).join(),
        )
      ) {
        ambiguous = true;
        for (const w of windows) for (const c of w.candidates) if (choices.size < 8) choices.add(c.entity);
        return;
      }
      links.push(...first.links);
      return first.entity;
    }
    const start = await endpoint(plan.mention!),
      end = await endpoint(analysis.end);
    if (start && end) {
      const found = await graph.path({ start, end, k, ...dates(view), limit: cap }, scopes);
      reads.push({ route: "path", count: found.paths.length });
      partial = found.partial;
      if ("visited" in found) progress.visited = found.visited;
      for (const path of found.paths)
        add({ ...path, links: [...links, ...(path.identity ?? [])], relevance: 1 });
    }
    return result();
  }
  if (plan.intent === "clarify") {
    ambiguous = true;
    return result();
  }
  if (plan.intent === "search") {
    // Expand only sparse results. Each alternate query is subject to the
    // same grant, snapshot and vector budget as the original query.
    const facts = new Set<string>();
    const expanded: Candidate[] = [];
    for (const query of new Set(plan.terms)) {
      const response = await graph.query(
        {
          ...dates(view),
          k,
          query,
          expand: q.expand,
          semantic: q.semantic,
          budget: q.budget,
          limit: Math.min(36, 3 * q.limit),
          plan: readerReplay && graph.config.plan === "dual" ? "history" : undefined,
        },
        scopes,
        beforeEncode,
        {
          progress,
          onDispute: (s, prefix) =>
            add({ edges: [...prefix, s], links: [], from: s.from, to: s.to, relevance: 1 }),
        },
      );
      reads.push({
        route: "search",
        count: response.hits.length,
        retrieval: response.retrieval,
        semanticUsed: response.semanticUsed,
        coverage: response.coverage,
      });
      partial ||= response.truncated;
      for (const h of response.hits) {
        facts.add(h.fact);
        for (const s of h.segments) fact(s, [], Number(h.exact) + h.score);
      }
      for (const s of response.disputes) fact(s, []);
      if (response.expansion) {
        partial ||= response.expansion.partial;
        for (const p of response.expansion.paths) {
          const seed = response.hits.find((h) => h.fact === p.edges[0]!.version.fact)!;
          expanded.push({
            edges: p.edges,
            links: p.identity ?? [],
            from: p.from,
            to: p.to,
            relevance: seed.score,
          });
        }
      }
      if (conflicts.length || facts.size >= Math.min(3, q.limit)) break;
    }
    // Reserve candidate space for direct hits from every alternate term.
    for (const row of expanded) add(row);
    return result();
  }

  const mention = plan.mention!;
  const { windows } = await graph.resolveEntity({ mention, k, ...dates(view), limit: 8 }, scopes);
  reads.push({ route: "resolve", count: windows.length });
  const anchors: Anchor[] = [];
  const registered = windows.some((w) => w.status !== "unknown");
  for (const w of windows) {
    if (w.status === "ambiguous") {
      ambiguous = true;
      for (const { entity } of w.candidates) if (choices.size < 8) choices.add(entity);
      continue;
    }
    // A literal graph ID remains addressable without an alias registry.
    // Never let that fallback fill a gap in an existing temporal alias.
    if (registered && w.status === "unknown") {
      partial = true;
      continue;
    }
    const candidate = w.candidates[0];
    const entity = candidate?.entity ?? mention;
    const links = candidate?.links ?? [];
    const prior = anchors.at(-1);
    if (
      prior &&
      prior.to === w.from &&
      prior.entity === entity &&
      links.length === prior.links.length &&
      links.every((link, i) => link.id === prior.links[i]?.id)
    )
      prior.to = w.to;
    else anchors.push({ entity, links, from: w.from, to: w.to });
  }
  if (ambiguous) return result();
  // Splitting a question into many identity periods must not multiply the
  // traversal budget. Stop explicitly rather than inventing coverage.
  if (anchors.length > 8) partial = true;
  const steps = view.scalarEnd ? plan.steps.slice(0, -1) : plan.steps;
  let scalarReads = 0;
  for (const anchor of anchors.slice(0, 8)) {
    const bounds = { k, ...dates(anchor) };
    const links = anchor.links;
    if (plan.intent === "lookup" || view.inverse) {
      const response = await graph.query(
        {
          ...bounds,
          subject: anchor.entity,
          predicate: view.inverse ?? plan.steps[0]!.predicate,
          semantic: "off",
          limit: cap,
        },
        scopes,
      );
      reads.push({ route: "lookup", count: response.hits.length });
      partial ||= response.truncated;
      for (const h of response.hits) for (const s of h.segments) if (!s.disputed) fact(s, links);
      for (const s of response.disputes) fact(s, links);
      continue;
    }
    const response = await graph.path({ ...bounds, start: anchor.entity, steps, limit: cap }, scopes, {
      progress,
      onDispute: (s, prefix) => add({ edges: [...prefix, s], links, from: s.from, to: s.to, relevance: 1 }),
    });
    reads.push({ route: "path", count: response.paths.length });
    partial ||= response.partial;
    for (const p of response.paths) {
      const support = [...links, ...(p.identity ?? [])];
      if (!view.scalarEnd) {
        add({ edges: p.edges, from: p.from, to: p.to, links: support, relevance: 1 });
        continue;
      }
      // Scalar facts have no adjacency records. Read the final property
      // only for reachable endpoints and only inside the surviving interval.
      if (scalarReads++ >= 8) {
        partial = true;
        break;
      }
      const lookup = await graph.query(
        {
          k,
          ...dates(p),
          subject: p.nodes.at(-1),
          predicate: plan.steps.at(-1)!.predicate,
          semantic: "off",
          limit: cap,
        },
        scopes,
      );
      partial ||= lookup.truncated;
      reads.push({ route: "lookup", count: lookup.hits.length });
      for (const h of lookup.hits)
        for (const s of h.segments) {
          add({ edges: [...p.edges, s], from: s.from, to: s.to, links: support, relevance: 1 });
        }
    }
    if (progress.visited >= 200 && anchor !== anchors.at(-1)) {
      partial = true;
      break;
    }
  }
  return result();
}
export type Collected = Awaited<ReturnType<typeof collect>>;
