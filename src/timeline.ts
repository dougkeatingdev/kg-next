import { OPEN, type Change, type Segment, type Version } from "./types";

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}

// Emit only populated half-open intervals. Active indices preserve the caller's
// batch order even when the changes arrive out of valid-time order.
function* slices<T>(rows: T[], bounds: (item: T) => [number, number]) {
  const events: { at: number; index: number; open: boolean }[] = [];
  rows.forEach((row, index) => {
    const [from, to] = bounds(row);
    if (from < to) events.push({ at: from, index, open: true }, { at: to, index, open: false });
  });
  events.sort((a, b) => a.at - b.at);
  const active = new Set<number>();
  let start = -Infinity;
  for (const { at, index, open } of events) {
    if (at > start && active.size) {
      const items = [...active].sort((a, b) => a - b).map((i) => rows[i]!);
      yield { from: start, to: at, items };
    }
    if (open) active.add(index);
    else active.delete(index);
    start = at;
  }
}

type Period = { from: number; to: number };

function winners(items: Change[], prior: Map<Change, Version>): Change[] {
  let authority = -Infinity;
  const selected: Change[] = [];
  for (const item of items) {
    if (item.authority < authority) continue;
    // Stored rows are already resolved. Their original action must never
    // execute a second time against another surviving row.
    if (
      item.authority > authority ||
      (!prior.has(item) && item.action !== "assert") ||
      selected[0]?.action === "retract"
    ) {
      selected.length = 0;
    }
    selected.push(item);
    authority = item.authority;
  }
  return selected;
}

function retain(periods: Period[], from: number, to: number) {
  const last = periods.at(-1);
  if (last?.to === from) last.to = to;
  else periods.push({ from, to });
}

/** Changes are in deterministic publication order. Only surviving periods are
 * materialized, so intermediate changes never receive a knowledge interval. */
export function prepareTimeline(current: Version[], changes: Change[], k: number) {
  if (!Number.isSafeInteger(k) || k < 1 || k >= OPEN) throw new Error("Invalid publication revision");
  const close: Version[] = [];
  const create: Version[] = [];
  const key = (row: Change) => JSON.stringify([row.scope, row.slot]);
  const existing = groupBy(current, key);
  for (const [slot, batch] of groupBy(changes, key)) {
    const prior = new Map<Change, Version>();
    for (const version of existing.get(slot) ?? []) prior.set(version, version);
    const rows = [...prior.keys(), ...batch];
    const retained = new Map<Change, Period[]>();
    for (const row of rows) {
      if (!Number.isSafeInteger(row.from) || !Number.isSafeInteger(row.to) || row.from >= row.to) {
        throw new Error("Invalid valid-time interval");
      }
      retained.set(row, []);
    }
    for (const { from, to, items } of slices(rows, (row) => [row.from, row.to])) {
      for (const row of winners(items, prior)) retain(retained.get(row)!, from, to);
    }
    for (const [row, periods] of retained) {
      const original = prior.get(row);
      if (original) {
        if (periods.length === 1 && periods[0]!.from === row.from && periods[0]!.to === row.to) continue;
        if (original.knownFrom >= k || original.knownTo !== OPEN)
          throw new Error("Expected prior open version");
        close.push({ ...original, knownTo: k });
      }
      for (const period of periods) {
        create.push({ ...row, ...period, id: crypto.randomUUID(), knownFrom: k, knownTo: OPEN });
      }
    }
  }
  return { close, create: create.sort((a, b) => a.from - b.from) };
}

/** Input is already filtered by entitlement and knowledge revision. */
export function resolveVisible(versions: Version[], from: number, to: number): Segment[] {
  const segments: Segment[] = [];
  for (const rows of groupBy(versions, (row) => row.slot).values()) {
    let previous: Segment[] = [];
    for (const part of slices(rows, (row) => [Math.max(from, row.from), Math.min(to, row.to)])) {
      // Include withdrawals when determining precedence, then omit them from
      // the answers. Equal claims from independent scopes retain their proofs.
      let authority = -Infinity;
      for (const row of part.items) authority = Math.max(authority, row.authority);
      const visible = part.items.filter((row) => row.authority === authority && row.action !== "retract");
      if (
        previous[0]?.to === part.from &&
        previous.length === visible.length &&
        previous.every((proof, i) => proof.version === visible[i])
      ) {
        for (const proof of previous) proof.to = part.to;
        continue;
      }
      const disputed = visible.some((row) => row.fact !== visible[0]!.fact);
      previous = visible.map((version) => ({ from: part.from, to: part.to, version, disputed }));
      for (const proof of previous) segments.push(proof);
    }
  }
  return segments.sort((a, b) => a.from - b.from);
}

/** Compare business intervals. Retaining an identical proof on a fresh version
 * after a split is not a change to what was believed in that fragment. */
export function changesBetween(before: Segment[], after: Segment[]) {
  const rows = [...before.map((s) => ({ s, prior: true })), ...after.map((s) => ({ s, prior: false }))];
  const events: Array<Period & { before: Segment[]; after: Segment[] }> = [];
  const signature = (pieces: Segment[]) =>
    JSON.stringify(
      pieces
        .map((s) =>
          JSON.stringify([
            s.version.fact,
            s.version.scope,
            s.version.catalog,
            s.disputed,
            s.version.evidence.map((e) => e.observation).sort(),
            s.version.identity?.links.map((link) => link.id),
          ]),
        )
        .sort(),
    );
  for (const group of groupBy(rows, (r) => r.s.version.slot).values()) {
    for (const { from, to, items } of slices(group, (r) => [r.s.from, r.s.to])) {
      const side = (prior: boolean) =>
        items.filter((i) => i.prior === prior).map(({ s }) => ({ ...s, from, to }));
      const left = side(true);
      const right = side(false);
      if (signature(left) !== signature(right)) events.push({ from, to, before: left, after: right });
    }
  }
  return events.sort((a, b) => a.from - b.from || a.to - b.to);
}
