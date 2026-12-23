import { check } from "./contracts";
import { resolveVisible } from "./timeline";
import type { Version } from "./types";

export type IdentityWindow = {
  from: number;
  to: number;
  links: Version[];
  canonical: (id: string) => string;
  chain: (id: string, visited?: Set<string>) => Version[];
};

const MAX_WINDOWS = 1024;
const MAX_WORK = 500_000;

function resolveWindow(from: number, to: number, links: Version[]): IdentityWindow {
  const edges = new Map<string, { target: string; proof: Version }>();
  for (const link of links) {
    if (link.predicate !== "@identity/redirect") continue;
    check("entity" in link.value && !link.negative, "Invalid identity redirect", 409);
    const target = link.value.entity;
    check(target !== link.subject, "Self redirect", 409);
    const prior = edges.get(link.subject);
    check(!prior || prior.target === target, "Ambiguous identity redirect", 409);
    // Keep all supporting rows in links, with a deterministic proof per hop.
    if (!prior || link.id < prior.proof.id) edges.set(link.subject, { target, proof: link });
  }

  // Resolve every component, including cycles unrelated to the requested ID.
  // Cache only representatives, not all suffixes of a potentially long path.
  const roots = new Map<string, string>();
  for (const source of edges.keys()) {
    if (roots.has(source)) continue;
    const path = new Set<string>();
    let id = source;
    while (!roots.has(id) && edges.has(id)) {
      check(!path.has(id), "Identity redirect cycle", 409);
      path.add(id);
      id = edges.get(id)!.target;
    }
    const root = roots.get(id) ?? id;
    for (const member of path) roots.set(member, root);
  }
  const canonical = (id: string) => roots.get(id) ?? id;
  function chain(id: string, visited?: Set<string>) {
    const proofs: Version[] = [];
    for (let edge = edges.get(id); edge; edge = edges.get(edge.target)) {
      if (visited?.has(edge.proof.id)) break;
      visited?.add(edge.proof.id);
      proofs.push(edge.proof);
    }
    return proofs;
  }

  const owners = new Map<string, string>();
  const keys = new Map<string, string>();
  for (const link of links) {
    if (link.predicate !== "@identity/external") continue;
    const namespace = link.qualifiers.namespace;
    check(
      namespace && !link.negative && "scalar" in link.value && typeof link.value.scalar === "string",
      "Invalid external identity key",
      409,
    );
    const key = link.value.scalar;
    const root = canonical(link.subject);
    const byKey = JSON.stringify([namespace, key]);
    const byRoot = JSON.stringify([namespace, root]);
    check(!owners.has(byKey) || owners.get(byKey) === root, "External key has multiple owners", 409);
    check(!keys.has(byRoot) || keys.get(byRoot) === key, "Identity has conflicting external keys", 409);
    owners.set(byKey, root);
    keys.set(byRoot, key);
  }
  return { from, to, links, canonical, chain };
}

/** Identity rows have already been filtered by authorization and knowledge revision. */
export function identityWindows(links: Version[], from: number, to: number): IdentityWindow[] {
  check(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from < to, "Invalid identity interval");
  check(links.length <= 25_000, "Too many identity links", 413);
  const rows = links.filter((v) => v.from < to && v.to > from);
  // Bound the per-slot sweep before resolveVisible can expand overlapping proofs.
  const slots = new Map<string, { count: number; bounds: Set<number> }>();
  for (const v of rows) {
    const slot = slots.get(v.slot) ?? { count: 0, bounds: new Set<number>() };
    slot.count++;
    slot.bounds.add(Math.max(from, v.from)).add(Math.min(to, v.to));
    slots.set(v.slot, slot);
  }
  let work = 0;
  for (const slot of slots.values()) work += slot.count * (slot.bounds.size - 1);
  check(work <= MAX_WORK, "Identity resolution exceeds work budget", 413);

  // Only winning evidence may introduce an outward-facing boundary.
  const events = new Map<number, { start: Version[]; end: Version[] }>();
  function event(at: number) {
    const entry = events.get(at) ?? { start: [], end: [] };
    events.set(at, entry);
    check(events.size <= MAX_WINDOWS + 1, "Too many identity windows", 413);
    return entry;
  }
  event(from);
  event(to);
  for (const s of resolveVisible(rows, from, to)) {
    if (s.version.predicate === "@identity/redirect" || s.version.predicate === "@identity/external")
      check(!s.disputed, "Ambiguous identity link", 409);
    event(s.from).start.push(s.version);
    event(s.to).end.push(s.version);
  }
  const windows: IdentityWindow[] = [];
  const active = new Set<Version>();
  const times = [...events.keys()].sort((a, b) => a - b);
  for (let i = 0; i < times.length - 1; i++) {
    const at = times[i]!;
    const { start, end } = events.get(at)!;
    for (const row of end) active.delete(row);
    for (const row of start) active.add(row);
    work += active.size;
    check(work <= MAX_WORK, "Identity resolution exceeds work budget", 413);
    windows.push(resolveWindow(at, times[i + 1]!, [...active]));
  }
  return windows;
}
