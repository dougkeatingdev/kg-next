import type { Surreal } from "surrealdb";
import { check, type Catalog } from "./contracts";
import { project } from "./identity";
import { identitySlots } from "./identity-slots";
import type { IdentityWindow } from "./identity-view";
import { decode } from "./publication";
import { resolveVisible } from "./timeline";
import type { Version } from "./types";

export type Projection = { windows: IdentityWindow[]; catalog: Catalog };
type View = { k: number; from: number; to: number; scopes: string[]; subject?: string };

// Slots include the raw subject, predicate and qualifiers. Always fetch the
// entire eligible slot across grants, including withdrawals without an index
// entry. A redirect may add competitors from other, unranked slots.
export async function reconcile(db: Surreal, selected: Set<string>, view: View, projection?: Projection) {
  const { k, from, to, scopes, subject } = view;
  const rows: Version[] = [];
  async function load(keys: string[]) {
    for (let i = 0; i < keys.length; i += 256) {
      const [page] = await db.query<[{ body: string; kt: number }[]]>(
        `SELECT body, kt FROM kg_assertion WHERE slot IN $slots AND domain IN $scopes
        AND kf <= $k AND kt > $k AND vf < $to AND vt > $from LIMIT $cap`,
        { slots: keys.slice(i, i + 256), k, from, to, scopes, cap: 25_001 - rows.length },
      );
      check(page.length + rows.length <= 25_000, "Too many competing assertions to reconcile", 413);
      rows.push(...page.map(decode));
    }
  }
  await load([...selected]);
  if (!projection)
    return { segments: resolveVisible(rows, from, to), reconciled: rows.length, expandedSlots: 0 };
  const { windows, catalog } = projection;
  const { canonical, raw } = identitySlots(rows, windows, catalog, subject);
  const additional = [...raw].filter((slot) => !selected.has(slot));
  await load(additional);
  // A competitor can project into an unrelated slot during another valid
  // period. Its competitors were not loaded for that slot, so omit it.
  const segments = project(rows, windows, catalog, subject).filter((s) => canonical.has(s.version.slot));
  return { segments, reconciled: rows.length, expandedSlots: additional.length };
}
