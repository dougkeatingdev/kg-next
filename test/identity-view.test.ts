import { expect, test } from "bun:test";
import { Fault } from "../src/contracts";
import { identityWindows } from "../src/identity-view";
import { OPEN, type Version } from "../src/types";

function link(
  subject: string,
  target: string,
  kind = "redirect",
  namespace = "registry",
  options: Partial<Version> = {},
): Version {
  const predicate = "@identity/" + kind;
  const qualifiers: Record<string, string> = kind === "external" ? { namespace } : {};
  const value = kind === "redirect" ? { entity: target } : { scalar: target };
  const slot = JSON.stringify([
    subject,
    predicate,
    qualifiers,
    kind === "alias" || kind === "type" ? target : null,
  ]);
  const fact = JSON.stringify([slot, value]);
  return {
    subject,
    predicate,
    qualifiers,
    value,
    slot,
    fact,
    id: fact,
    from: 0,
    to: OPEN,
    knownFrom: 1,
    knownTo: OPEN,
    action: "assert",
    negative: false,
    scope: "public",
    authority: 1,
    evidence: [],
    catalog: 1,
    text: target,
    ...options,
  };
}

function reject(links: Version[], status = 409) {
  try {
    identityWindows(links, 0, OPEN);
  } catch (error) {
    expect(error).toBeInstanceOf(Fault);
    expect((error as Fault).status).toBe(status);
    return;
  }
  throw new Error("Expected identity resolution to fail");
}

test("windows cover uncovered time, clip overlaps and retain proofs in path order", () => {
  const ab = { ...link("A", "B"), from: 3, to: 8 };
  const bc = { ...link("B", "C"), from: 5, to: 11 };
  const windows = identityWindows([bc, ab], 1, 10);
  expect(windows.map((w) => [w.from, w.to, w.canonical("A"), w.canonical("B")])).toEqual([
    [1, 3, "A", "B"],
    [3, 5, "B", "B"],
    [5, 8, "C", "C"],
    [8, 10, "A", "C"],
  ]);
  expect(windows[0]!.links).toEqual([]);
  expect(windows[2]!.chain("A")).toEqual([ab, bc]);
  expect(windows[2]!.chain("C")).toEqual([]);
  expect(windows[3]!.chain("A")).toEqual([]);
  const empty = identityWindows([], -5, 0);
  expect(empty).toHaveLength(1);
  expect(empty[0]).toMatchObject({ from: -5, to: 0, links: [] });
  expect(empty[0]!.canonical("unknown")).toBe("unknown");
});

test("withdrawals interrupt weaker links while suppressed rows add no boundaries", () => {
  const base = link("A", "B");
  const weak = { ...link("A", "C"), authority: 0, from: 1, to: 8 };
  const withdrawal = { ...base, action: "retract" as const, scope: "private", authority: 2, from: 3, to: 5 };
  const windows = identityWindows([base, weak, withdrawal], 0, 10);
  expect(windows.map((w) => [w.from, w.to, w.links, w.canonical("A")])).toEqual([
    [0, 3, [base], "B"],
    [3, 5, [], "A"],
    [5, 10, [base], "B"],
  ]);
});

test("reject self references, simultaneous cycles and competing redirect targets", () => {
  const ab = link("A", "B");
  reject([link("A", "A")]);
  reject([ab, link("B", "C"), link("C", "A")]);
  reject([ab, { ...link("A", "C"), scope: "private" }]);
  const ba = { ...link("B", "A"), from: 4 };
  expect(identityWindows([{ ...ab, to: 4 }, ba], 0, 7)).toHaveLength(2);
  reject([{ ...ab, to: 5 }, ba]);
  expect(identityWindows([{ ...ab, to: 5 }, ba], 5, 7)[0]!.canonical("B")).toBe("A");
});

test("equal corroboration retains all proofs and chooses a stable chain", () => {
  const a = { ...link("A", "B"), id: "a" };
  const b = { ...a, id: "b", scope: "private" };
  const [view] = identityWindows([b, a], 0, 1);
  expect(view!.links).toHaveLength(2);
  expect(view!.chain("A")).toEqual([a]);
});

test("external keys are unique in both directions after canonicalization, separately per namespace", () => {
  const a = link("A", "17", "external");
  const b = link("B", "17", "external");
  const redirect = link("A", "B");
  reject([a, b]);
  reject([a, link("A", "18", "external")]);
  reject([a, redirect, link("B", "18", "external")]);
  reject([a, b, { ...redirect, to: 3 }]);
  const other = link("B", "18", "external", "other");
  expect(identityWindows([a, b, redirect, other], 0, 5)[0]!.links).toHaveLength(4);
  expect(
    identityWindows(
      [
        { ...a, to: 5 },
        { ...b, from: 5 },
      ],
      0,
      10,
    ),
  ).toHaveLength(2);
});

test("shared aliases and multiple types do not merge identities", () => {
  const links = [
    link("A", "Sam", "alias"),
    link("B", "Sam", "alias"),
    link("A", "Operator", "type"),
    link("A", "Owner", "type"),
  ];
  const [view] = identityWindows(links, 0, 1);
  expect(view!.canonical("A")).toBe("A");
  expect(view!.canonical("B")).toBe("B");
  expect(view!.links).toHaveLength(4);
});

test("reject unbounded slicing and excessive per-slot overlap without returning partial windows", () => {
  const rows = Array.from({ length: 600 }, (_, i) => ({
    ...link("A", String(i), "alias"),
    from: i * 2,
    to: i * 2 + 1,
  }));
  reject(rows, 413);
  reject(
    rows.map((v, i) => ({ ...v, slot: "single", to: 2000 - i })),
    413,
  );
});
