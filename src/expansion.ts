import type { Surreal } from "surrealdb";
import type { z } from "zod";
import { digest, type Catalog, type expandSchema, type pathSchema } from "./contracts";
import { record } from "./database";
import { inversePredicate } from "./ontology";
import { chainProof } from "./identity";
import type { IdentityWindow } from "./identity-view";
import { reconcile } from "./reconcile";
import type { Path } from "./search";
import type { Segment } from "./types";

type Context = {
  db: Surreal;
  scopes: string[];
  meta: { k: number; from: number; to: number };
  catalog: Catalog;
  identities: IdentityWindow[];
  resolve: (name: string) => string;
};
type Window = IdentityWindow | undefined;
type Direction = "in" | "out" | "both";
type Filters = { allow?: string[]; deny?: string[]; inverse?: string[] };
type Progress = { visited: number; probes?: number };
export type ExpansionOptions = {
  progress: Progress;
  onDispute: (s: Segment, prefix: Segment[]) => void;
};
const budget = 200;

function filters(context: Context, q: Filters) {
  const canonical = (name: string) => inversePredicate(context.catalog, name) ?? context.resolve(name);
  return {
    allow: q.allow?.filter((name) => !inversePredicate(context.catalog, name)).map(canonical),
    inverse: q.allow?.filter((name) => inversePredicate(context.catalog, name)).map(canonical),
    deny: q.deny?.map(canonical),
  };
}

// Only the endpoints and fixed clause forms are interpolated. Resolve the
// complete authorized slot before deciding whether a matching arc survives.
export async function readFrontier(
  context: Context,
  w: Window,
  nodes: string[],
  direction: Direction,
  filter: Filters,
  remaining: number,
) {
  const { db, scopes, meta, catalog } = context;
  const frontier = new Set(nodes);
  if (w)
    for (const link of w.links) {
      if (link.predicate === "@identity/redirect" && frontier.has(w.canonical(link.subject)))
        frontier.add(link.subject);
    }
  const keys = [...frontier].map((node) => record("entity", digest(node)));
  const where = [
    direction === "both"
      ? "(in IN $keys OR out IN $keys)"
      : direction === "out"
        ? "in IN $keys"
        : "out IN $keys",
    "domain IN $scopes AND kf <= $k AND kt > $k AND vf < $to AND vt > $from",
  ];
  if (filter.inverse?.length) {
    // The direction of an inverse allow entry is relative to the declared
    // relationship. A deny excludes the underlying predicate in either form.
    if (direction === "both") where.push("(pred IN $allow OR pred IN $inverse)");
    else {
      const forward = where[0]!;
      const backward = direction === "out" ? "out IN $keys" : "in IN $keys";
      where[0] = `((${forward} AND pred IN $allow) OR (${backward} AND pred IN $inverse))`;
    }
  } else if (filter.allow) where.push("pred IN $allow");
  if (filter.deny?.length) where.push("pred NOT IN $deny");
  const view = { k: meta.k, scopes, from: w?.from ?? meta.from, to: w?.to ?? meta.to };
  const [arcs] = await db.query<[{ slot: string; uid: string }[]]>(
    `SELECT assertion.slot AS slot, assertion.uid AS uid FROM kg_arc WHERE ${where.join(" AND ")} LIMIT $cap`,
    { ...view, keys, ...filter, cap: remaining + 1 },
  );
  const selected = arcs.slice(0, remaining);
  const ids = new Set(selected.map((a) => a.uid));
  const slots = new Set(selected.map((a) => a.slot));
  const result = slots.size
    ? await reconcile(db, slots, view, w ? { windows: [w], catalog } : undefined)
    : undefined;
  const segments = result?.segments.filter((s) => ids.has(s.version.id)) ?? [];
  return {
    segments,
    rivals: result?.segments.filter((s) => s.disputed && !ids.has(s.version.id)) ?? [],
    count: selected.length,
    partial: arcs.length > remaining,
  };
}

const tip = (path: Path) => path.nodes.at(-1)!;
const reverse = (d: Direction) => (d === "both" ? d : d === "out" ? "in" : "out");

// Charge raw candidates even if reconciliation suppresses them. Repeated
// arrivals and split segments can cost more than the original arc selection.
async function advance(
  context: Context,
  w: Window,
  paths: Path[],
  direction: Direction,
  filter: Filters,
  progress: Progress,
  fanout = budget,
  onDispute?: ExpansionOptions["onDispute"],
) {
  const next: Path[] = [];
  const remaining = budget - progress.visited;
  if (!remaining || (progress.probes ?? 0) >= budget) return { next, partial: true };
  progress.probes = (progress.probes ?? 0) + 1;
  const read = await readFrontier(context, w, paths.map(tip), direction, filter, remaining);
  let visits = 0;
  const finish = (partial: boolean) => {
    progress.visited += Math.max(visits, read.count);
    return { next, partial };
  };
  for (const path of paths) {
    let emitted = 0;
    for (const edge of read.segments) {
      const { subject, value, negative, action } = edge.version;
      if (!("entity" in value) || action === "retract") continue;
      const inverse = filter.inverse?.includes(edge.version.predicate);
      const orientation = inverse
        ? filter.allow?.includes(edge.version.predicate)
          ? "both"
          : reverse(direction)
        : direction;
      const target =
        orientation !== "in" && subject === tip(path)
          ? value.entity
          : orientation !== "out" && value.entity === tip(path)
            ? subject
            : undefined;
      if (!target) continue;
      if (visits === remaining) return finish(true);
      visits++;
      const from = Math.max(path.from, edge.from),
        to = Math.min(path.to, edge.to);
      if (from >= to) continue;
      if (edge.disputed) {
        if (onDispute) {
          onDispute({ ...edge, from, to }, path.edges);
          // A reverse traversal sees only the matching object's arc. Preserve
          // the other authorized alternatives from its reconciled slot.
          for (const rival of read.rivals) {
            if (rival.version.slot !== edge.version.slot || rival.from >= to || from >= rival.to) continue;
            if (visits === remaining) return finish(true);
            visits++;
            onDispute({ ...rival, from: Math.max(from, rival.from), to: Math.min(to, rival.to) }, path.edges);
          }
        }
        continue;
      }
      if (negative || path.nodes.includes(target)) continue;
      if (emitted >= fanout) {
        read.partial = true;
        continue;
      }
      emitted++;
      next.push({ nodes: [...path.nodes, target], edges: [...path.edges, edge], from, to });
    }
  }
  return finish(read.partial);
}

export async function expandHits(
  context: Context,
  hits: { segments: Segment[] }[],
  q: z.infer<typeof expandSchema>,
  options?: ExpansionOptions,
) {
  const progress = options?.progress ?? { visited: 0 };
  const paths: Path[] = [];
  const filter = filters(context, q);
  let partial = false;
  const result = () => ({ paths, partial, visited: progress.visited });
  const windows = context.identities.length ? context.identities : [undefined];
  let frontier: { w: Window; path: Path }[] = [];
  for (const hit of hits.slice(0, q.seeds))
    for (const edge of hit.segments) {
      const { subject, value, negative, action } = edge.version;
      if (edge.disputed || negative || action === "retract") continue;
      for (const w of windows) {
        const from = Math.max(edge.from, w?.from ?? edge.from),
          to = Math.min(edge.to, w?.to ?? edge.to);
        if (from >= to) continue;
        const nodes =
          "entity" in value
            ? [
                [subject, value.entity],
                [value.entity, subject],
              ]
            : [[subject]];
        for (const chain of nodes) {
          if (frontier.length === budget) {
            partial = true;
            break;
          }
          frontier.push({ w, path: { nodes: chain, edges: [edge], from, to } });
        }
        if (partial) break;
      }
      if (partial) break;
    }
  for (let depth = 0; depth < q.hops; depth++) {
    const following: typeof frontier = [];
    for (const { w, path } of frontier) {
      const step = await advance(context, w, [path], "both", filter, progress, q.fanout, options?.onDispute);
      partial ||= step.partial;
      for (const child of step.next) {
        paths.push(child);
        following.push({ w, path: child });
      }
    }
    frontier = following;
  }
  return result();
}

export async function shortest(context: Context, q: z.infer<typeof pathSchema> & { end: string }) {
  const progress: Progress = { visited: 0 };
  const direction = q.direction ?? "both";
  const filter = filters(context, q);
  const paths: Path[] = [];
  const result = (partial: boolean) => ({ paths, partial, visited: progress.visited });
  const windows = context.identities.length ? context.identities : [undefined];
  const states = windows.map((w) => {
    const root = (node: string): Path => ({
      nodes: [w?.canonical(node) ?? node],
      edges: [],
      from: w?.from ?? context.meta.from,
      to: w?.to ?? context.meta.to,
    });
    return { w, left: [root(q.start)], right: [root(q.end)] };
  });
  // Alternate complete layers across all windows. At distance d, every
  // simple d-hop path has a unique split at ceil(d/2). A global node-seen
  // set would lose chains reaching that split in different time intervals.
  for (let distance = 1; distance <= (q.maxHops ?? 4); distance++) {
    const left = distance % 2 === 1;
    for (const state of states) {
      if (!state.left.length || !state.right.length) continue;
      const side = left ? "left" : "right";
      const layer = await advance(
        context,
        state.w,
        state[side],
        left ? direction : reverse(direction),
        filter,
        progress,
      );
      if (layer.partial) {
        paths.length = 0;
        return result(true);
      }
      state[side] = layer.next;
      for (const a of state.left)
        for (const b of state.right) {
          if (tip(a) !== tip(b)) continue;
          const from = Math.max(a.from, b.from),
            to = Math.min(a.to, b.to);
          if (from >= to) continue;
          const nodes = [...a.nodes, ...b.nodes.slice(0, -1).reverse()];
          if (new Set(nodes).size !== nodes.length) continue;
          if (paths.length === q.limit) return result(true);
          const identity = state.w ? chainProof(state.w, [q.start, q.end]) : undefined;
          paths.push({ nodes, edges: [...a.edges, ...b.edges.slice().reverse()], from, to, identity });
        }
    }
    if (paths.length) break;
  }
  return result(false);
}
