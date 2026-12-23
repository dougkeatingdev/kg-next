import { expect, test } from "bun:test";
import { prepareTimeline, resolveVisible } from "../src/timeline";
import { OPEN, type Change, type Version } from "../src/types";

function claim(fact: string, from: number, to: number, options: Partial<Change> = {}): Change {
  return {
    subject: "M",
    predicate: "owner",
    value: { entity: fact },
    qualifiers: {},
    negative: false,
    scope: "public",
    authority: 1,
    action: "assert",
    from,
    to,
    slot: "M-owner",
    fact,
    catalog: 1,
    text: fact,
    evidence: [
      {
        observation: fact,
        source: "register",
        revision: "1",
        digest: "digest",
        start: 0,
        end: fact.length,
        quote: fact,
      },
    ],
    ...options,
  };
}

function read(rows: Version[], from = 0, to = OPEN) {
  return resolveVisible(rows, from, to).map((s) => [s.from, s.to, s.version.fact, s.disputed]);
}

test("retroactive correction preserves earlier belief and both surviving proofs", () => {
  const original = prepareTimeline([], [claim("Atlas", 1, 13)], 40).create;
  const { close, create } = prepareTimeline(original, [claim("Birch", 4, 7, { action: "replace" })], 71);
  expect(close).toEqual([{ ...original[0]!, knownTo: 71 }]);
  expect(original[0]!.knownTo).toBe(OPEN);
  const at = (k: number) => [...close, ...create].filter((v) => v.knownFrom <= k && k < v.knownTo);
  expect(read(at(70))).toEqual([[1, 13, "Atlas", false]]);
  expect(read(at(71))).toEqual([
    [1, 4, "Atlas", false],
    [4, 7, "Birch", false],
    [7, 13, "Atlas", false],
  ]);
  expect(read(at(71), 4, 5)).toEqual([[4, 5, "Birch", false]]);
  expect(read(at(71), 7, 8)).toEqual([[7, 8, "Atlas", false]]);
  expect(new Set([...close, ...create].map((v) => v.id)).size).toBe(4);
  for (const row of create.filter((v) => v.fact === "Atlas"))
    expect(row.evidence).toEqual(original[0]!.evidence);
});

test("batch order overrides valid-start order across prior versions and gaps", () => {
  const prior = prepareTimeline([], [claim("A", 0, 3), claim("B", 4, OPEN)], 1).create;
  const { close, create } = prepareTimeline(
    prior,
    [
      claim("C", 3, 5, { action: "replace" }),
      claim("D", 2, 6, { action: "replace" }),
      claim("E", 1, 8, { authority: 0, action: "replace" }),
    ],
    2,
  );
  expect(close).toHaveLength(2);
  expect(create.every((v) => v.knownFrom === 2 && v.knownTo === OPEN)).toBe(true);
  expect(read(create)).toEqual([
    [0, 2, "A", false],
    [2, 6, "D", false],
    [6, OPEN, "B", false],
  ]);
});

test("tied values dispute only the overlap and duplicate support is preserved", () => {
  const first = prepareTimeline([], [claim("A", 0, 9, { action: "replace" })], 1).create;
  const more = claim("A", 0, 9);
  more.evidence[0]!.observation = "independent";
  const { close, create } = prepareTimeline(first, [more, claim("B", 3, 5)], 2);
  expect(close).toHaveLength(0);
  const rows = [...first, ...create];
  expect(read(rows, 0, 3)).toEqual([
    [0, 3, "A", false],
    [0, 3, "A", false],
  ]);
  expect(read(rows, 3, 5)).toEqual([
    [3, 5, "A", true],
    [3, 5, "A", true],
    [3, 5, "B", true],
  ]);
  expect(prepareTimeline(rows, [claim("D", 3, 4, { authority: 0 })], 3)).toEqual({ close: [], create: [] });
});

test("private correction and withdrawal do not alter the public timeline", () => {
  const original = prepareTimeline([], [claim("A", 1, OPEN)], 1).create;
  const restricted = { scope: "restricted", authority: 2 };
  const { close, create } = prepareTimeline(
    original,
    [
      claim("B", 3, 6, { ...restricted, action: "replace" }),
      claim("B", 5, 7, { ...restricted, action: "retract" }),
    ],
    2,
  );
  expect(close).toHaveLength(0);
  expect(read(original)).toEqual([[1, OPEN, "A", false]]);
  expect(read([...original, ...create])).toEqual([
    [1, 3, "A", false],
    [3, 5, "B", false],
    [7, OPEN, "A", false],
  ]);
  expect(read([...original, ...create.map((v) => ({ ...v, authority: 0 }))])).toEqual(read(original));
});

test("withdrawing a set member preserves other slots and creates no negative claim", () => {
  const a = claim("A", 0, 7, { slot: "member-A" });
  const b = claim("B", 0, 7, { slot: "member-B" });
  const { create } = prepareTimeline([], [a, b, { ...a, from: 2, to: 4, action: "retract" }], 1);
  expect(read(create, 2, 4)).toEqual([[2, 4, "B", false]]);
  expect(read(create, 4, 5)).toHaveLength(2);
});

test("reject empty intervals and reserved publication revisions", () => {
  expect(() => prepareTimeline([], [claim("A", 1, 1)], 1)).toThrow();
  expect(() => prepareTimeline([], [claim("A", 1, OPEN)], OPEN)).toThrow();
});

test("a prior replacement cannot replay against a tied assertion when rows load in reverse", () => {
  const prior = prepareTimeline(
    [],
    [claim("A", 1, 8, { action: "replace" }), claim("B", 1, 8)],
    1,
  ).create.reverse();
  const ignored = claim("C", 2, 5, { action: "replace", authority: 0 });
  expect(prepareTimeline(prior, [ignored], 2)).toEqual({ close: [], create: [] });
  const restricted = prepareTimeline(
    [],
    [claim("C", 2, 5, { scope: "restricted", action: "replace" })],
    2,
  ).create;
  expect(read([...prior, ...restricted], 2, 5)).toEqual([
    [2, 5, "B", true],
    [2, 5, "A", true],
    [2, 5, "C", true],
  ]);
});
