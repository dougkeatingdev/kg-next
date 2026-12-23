import { expect, test } from "bun:test";
import { normalize, paths, rank } from "../src/search";
import type { Segment, Version } from "../src/types";

const window = { from: 0, to: 10, limit: 10 };
function row(id: string, overrides: Partial<Version> = {}): Segment {
  const version: Version = {
    id,
    fact: id,
    slot: id,
    subject: "A",
    predicate: "owns",
    value: { entity: "B" },
    qualifiers: {},
    negative: false,
    scope: "public",
    authority: 1,
    action: "assert",
    from: 0,
    to: 10,
    knownFrom: 1,
    knownTo: 100,
    evidence: [],
    catalog: 1,
    text: "rare token",
    ...overrides,
  };
  return { version, from: version.from, to: version.to, disputed: false };
}

test("one RRF vote per channel across disjoint segments, retain all proofs", () => {
  const a = row("a", { to: 3 });
  const b = row("b", { from: 5, fact: "a", text: "different" });
  const options = { ...window, query: "rare", vectors: new Map([["b", [1, 0]]]), queryVector: [1, 0] };
  const { hits } = rank([b, a], options);
  expect(hits).toHaveLength(1);
  expect(hits[0]!.score).toBeCloseTo(2 / 61, 10);
  expect(hits[0]!.segments).toEqual([a, b]);
  expect(rank([a, b], { ...options, throughout: true }).hits).toHaveLength(0);
  const gap = row("c", { from: 3, to: 5, fact: "a" });
  expect(rank([a, gap, b], { ...options, throughout: true }).hits).toHaveLength(1);
  gap.disputed = true;
  expect(rank([a, gap, b], { ...options, throughout: true }).hits).toHaveLength(0);
  expect(rank([a, gap, b], options).hits[0]!.segments[1]!.disputed).toBe(true);
});

test("BM25 statistics are scope-local and fragmented facts do not crowd the list", () => {
  const a = row("a", { text: "rare common common common" });
  const b = row("b", { text: "rare rare" });
  const c = row("c", { scope: "private" });
  const { hits } = rank([a, b, c, { ...b, from: 5 }], { ...window, query: "rare" });
  expect(hits.map((h) => [h.fact, h.lexicalRank])).toEqual([
    ["b", 1],
    ["c", 1],
    ["a", 2],
  ]);
});

test("exact identifiers outrank dense and lexical votes, even without embeddings", () => {
  const result = rank([row("abc-1"), row("other", { text: "abc-1" })], {
    ...window,
    query: "abc-1",
    limit: 1,
    vectors: new Map([["other", [1]]]),
    queryVector: [1],
  });
  expect(result.truncated).toBe(true);
  expect(result.hits[0]!.fact).toBe("abc-1");
});

test("normalize prefixes independently, rescore with full vectors and disclose shortlist losses", () => {
  const vectors = new Map([
    ["a", [1, 0, -10]],
    ["b", [1, 1, 10]],
    ["c", [100, 200, 200]],
  ]);
  const corpus = [...vectors.keys()].map((id) => row(id));
  const options = { ...window, query: "", queryVector: [1, 0, 2], vectors, candidates: 2 };
  const exact = rank(corpus, options);
  expect(exact.approximate).toBe(false);
  expect(exact.hits.map((h) => h.fact)).toEqual(["b", "c", "a"]);
  const short = rank(corpus, { ...options, prefix: 2 });
  expect(short.approximate).toBe(true);
  expect(short.hits.map((h) => h.fact)).toEqual(["b", "a"]);
  const fallback = rank(corpus, { ...options, prefix: 2, queryVector: [0, 0, 1] });
  expect(fallback.approximate).toBe(false);
  expect(fallback.hits).toHaveLength(3);
  expect(() => normalize([0, 0])).toThrow();
  expect(() => normalize([NaN])).toThrow();
  expect(() => rank(corpus, { ...options, queryVector: [1] })).toThrow();
});

test("directed paths preserve separate arrivals, intersect periods and exclude disputed or negative edges", () => {
  const incoming = row("in", { subject: "C", from: 4 });
  const rows = [
    row("early", { to: 4 }),
    row("late", { from: 5 }),
    incoming,
    row("negative", { negative: true }),
    { ...row("disputed"), disputed: true },
  ];
  const options = {
    ...window,
    start: "A",
    end: "C",
    to: 8,
    steps: [
      { predicate: "owns", direction: "out" as const },
      { predicate: "owns", direction: "in" as const },
    ],
  };
  const result = paths(rows, options);
  expect(result.partial).toBe(false);
  expect(result.paths).toEqual([{ nodes: ["A", "B", "C"], edges: [rows[1]!, incoming], from: 5, to: 8 }]);
  expect(paths(rows, { ...options, budget: 1 }).partial).toBe(true);
  expect(paths([...rows, row("another")], { ...options, limit: 1 }).partial).toBe(true);
});

test("external scores only vote through surviving versions, never through shared slots or fact IDs", () => {
  const expired = row("prior", { slot: "slot", fact: "same", to: 4 });
  const correction = row("new", { slot: "slot", action: "replace", from: 4, text: "different" });
  const reissued = row("reissued", { fact: "same", from: 6 });
  const scores = new Map([
    ["prior", 1],
    ["hidden", 0.9],
  ]);
  const options = { ...window, query: "rare", lexicalScores: scores, semanticScores: scores };
  const rows = [expired, correction, reissued];
  expect(rank(rows, { ...options, from: 4 }).hits).toEqual([]);
  expect(rank(rows, { ...options, throughout: true }).hits).toEqual([]);
  expect(rank(rows, options).hits.map((h) => h.segments)).toEqual([[expired, reissued]]);
});

test("empty external channels override local recall independently, exact IDs stay protected", () => {
  const rows = [row("v")];
  const options = { ...window, query: "rare", vectors: new Map([["v", [1]]]), queryVector: [1] };
  const lexicalScores = new Map<string, number>();
  const semanticScores = new Map<string, number>();
  expect(rank(rows, { ...options, lexicalScores }).hits[0]!.denseRank).toBe(1);
  expect(rank(rows, { ...options, semanticScores }).hits[0]!.lexicalRank).toBe(1);
  const external = { ...options, queryVector: [0, 0], lexicalScores, semanticScores };
  expect(rank(rows, external).hits).toEqual([]);
  expect(rank(rows, { ...external, query: "v" }).hits[0]).toMatchObject({ exact: true, score: 0 });
});

test("external BM25 ranks stay scope-local, duplicate segments collapse before stable tie breaking", () => {
  const early = row("v1", { fact: "a", to: 3 });
  const late = row("v2", { fact: "a", from: 4 });
  const rows = [row("b"), late, row("c", { scope: "private" }), early, { ...early, from: 1 }];
  const options = {
    ...window,
    query: "rare",
    lexicalScores: new Map([
      ["b", 7],
      ["v1", 4],
      ["v2", 7],
      ["c", 0.01],
    ]),
    semanticScores: new Map([
      ["b", 0],
      ["v2", -1],
      ["v1", 0],
      ["c", -0.8],
    ]),
  };
  for (const input of [rows, [...rows].reverse()]) {
    const { hits } = rank(input, options);
    expect(hits.map((h) => [h.fact, h.lexicalRank, h.denseRank])).toEqual([
      ["a", 1, 1],
      ["c", 1, 3],
      ["b", 2, 2],
    ]);
    expect(hits[0]!.segments).toHaveLength(3);
    expect(hits[0]!.score).toBeCloseTo(2 / 61, 12);
  }
});
