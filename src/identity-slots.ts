import { check, digest, type Catalog } from "./contracts";
import type { IdentityWindow } from "./identity-view";
import type { Value, Version } from "./types";

type Descriptor = {
  subject: string;
  predicate: string;
  qualifiers: Version["qualifiers"];
  value?: Value; // Only set predicates distinguish objects in the slot.
};

function key({ predicate, qualifiers }: Descriptor, subject: string, value?: Value) {
  const base = [subject, predicate, qualifiers];
  return digest(value ? [...base, value] : base);
}

export function identitySlots(
  seeds: Version[],
  windows: IdentityWindow[],
  catalog: Catalog,
  selector?: string,
) {
  const raw = new Set<string>();
  const descriptors = new Map<string, Descriptor>();
  const cardinality = new Map(catalog.predicates.map((p) => [p.id, p.cardinality]));
  let remaining = 500_000;
  function charge(n: number) {
    remaining -= n;
    check(remaining >= 0, "Narrow the identity slot expansion", 413);
  }
  function add(slot: string) {
    raw.add(slot);
    check(raw.size <= 25_000, "Too many identity slots", 413);
  }
  charge(seeds.length * (windows.length + 1) + windows.length);
  for (const v of seeds) add(v.slot);

  // Several evidence rows in one storage slot have the same projection in a
  // given window. Only the first overlapping row needs to be hashed.
  const seen = new Set<string>();
  for (const w of windows) {
    const selected = selector === undefined ? undefined : w.canonical(selector);
    const projected = new Set<string>();
    for (const v of seeds) {
      if (v.from >= w.to || v.to <= w.from || projected.has(v.slot)) continue;
      projected.add(v.slot);
      const subject = w.canonical(v.subject);
      if (selected !== undefined && subject !== selected) continue;
      const kind = cardinality.get(v.predicate);
      check(kind, "Missing predicate in identity view", 409);
      const value =
        kind === "one" ? undefined : "entity" in v.value ? { entity: w.canonical(v.value.entity) } : v.value;
      const signature = JSON.stringify([v.slot, subject, value && "entity" in value ? value.entity : null]);
      if (seen.has(signature)) continue;
      seen.add(signature);
      const d = { subject, predicate: v.predicate, qualifiers: v.qualifiers, value };
      descriptors.set(key(d, subject, value), d);
      check(descriptors.size <= 25_000, "Too many canonical identity slots", 413);
    }
  }

  // Competitors may exist only before or after the seed. Never combine the
  // subject members of one window with the object members of another.
  const canonical = new Set(descriptors.keys());
  if (!canonical.size) return { raw, canonical };
  for (const w of windows) {
    charge(descriptors.size + w.links.length);
    const selected = selector === undefined ? undefined : w.canonical(selector);
    const reverse = new Map<string, Set<string>>();
    for (const link of w.links) {
      if (link.predicate !== "@identity/redirect") continue;
      const root = w.canonical(link.subject);
      const members = reverse.get(root) ?? new Set([root]);
      reverse.set(root, members);
      members.add(link.subject);
    }
    for (const d of descriptors.values()) {
      if (selected !== undefined && d.subject !== selected) continue;
      if (w.canonical(d.subject) !== d.subject) continue;
      const object = d.value && "entity" in d.value ? d.value.entity : undefined;
      if (object !== undefined && w.canonical(object) !== object) continue;
      const subjects = reverse.get(d.subject);
      const objects = object === undefined ? undefined : reverse.get(object);
      charge((subjects?.size ?? 1) * (objects?.size ?? 1));
      for (const subject of subjects ?? [d.subject]) {
        if (objects) {
          for (const entity of objects) add(key(d, subject, { entity }));
        } else add(key(d, subject, d.value));
      }
    }
  }
  return { raw, canonical };
}
