import { expect, test } from "bun:test";
import { Graph, proof } from "../src/graph";
import type { Segment } from "../src/types";

const visible = ["public"];
const cleared = ["public", "restricted"];
const year = { from: "2026-01-01", to: "2027-01-01" };
const middle = { validFrom: "2026-04-01", validTo: "2026-07-01" };
const may = { at: "2026-05-15" };
const dense = { query: "roster", semantic: "strict" };
const lexical = { query: "Atlas", semantic: "off" };

function scenario(name: string, run: (graph: Graph) => Promise<void>) {
  test(name, async () => {
    const graph = await Graph.open({
      graph: "identity_indexed",
      endpoint: "mem://",
      model: "synthetic",
      dimensions: 4,
      indexDimensions: 2,
      allowedScopes: cleared,
      inference: {
        extract: async () => [],
        embed: async (texts) =>
          texts.map((text) =>
            text.includes("Birch") ? [0, 1, 0, 1] : text.includes("Cedar") ? [1, 1, 1, 1] : [1, 0, 1, 0],
          ),
      },
    });
    try {
      await graph.release({
        base: 0,
        operation: "schema",
        catalog: {
          mode: "fixed",
          predicates: [
            { id: "employer", kind: "entity", cardinality: "one" },
            { id: "member", kind: "entity", cardinality: "set" },
          ],
        },
      });
      await run(graph);
    } finally {
      await graph.close();
    }
  });
}

function fact(
  g: Graph,
  base: number,
  subject: string,
  entity: string,
  { scope = "public", predicate = "employer", authority = 0, action = "assert" } = {},
) {
  const text = [subject, predicate, entity].join(" ");
  return g.publish({
    operation: "fact-" + base,
    base,
    scope,
    authority,
    source: { id: "record-" + base, family: "registry", revision: "1", text },
    claims: [
      {
        subject,
        predicate,
        value: { entity },
        action,
        start: 0,
        end: text.length,
        validFrom: year.from,
        validTo: year.to,
      },
    ],
  });
}

type Link = { entity: string; target: string; validFrom?: string; validTo?: string; action?: "retract" };
async function link(g: Graph, base: number, input: Link[], scope = "public") {
  let text = "";
  const links = input.map((item) => {
    const start = text.length;
    text += item.entity + " redirects to " + item.target + "\n";
    return { kind: "redirect", validFrom: year.from, ...item, start, end: text.length - 1 };
  });
  await g.identify(
    {
      base,
      operation: "redirect-" + base,
      scope,
      links,
      source: { id: "directory-" + base, family: "directory", revision: "1", text },
    },
    cleared,
  );
  await g.embeddings.drain(64);
}

type Response = Awaited<ReturnType<Graph["query"]>>;
function evidence(result: Response) {
  // Preserve all source and identity proofs while ignoring order and scores.
  const proofs = (segments: Segment[]) => segments.map((s) => JSON.stringify(proof(s))).sort();
  return {
    hits: result.hits
      .map((h) => ({ fact: h.fact, exact: h.exact, proofs: proofs(h.segments) }))
      .sort((a, b) => a.fact.localeCompare(b.fact)),
    disputes: proofs(result.disputes),
  };
}

async function compare(
  g: Graph,
  input: { query: string; semantic: string; k?: number } & Record<string, unknown>,
  scopes = visible,
) {
  const reference = await g.query({ ...input, plan: "exact" }, scopes);
  const head = (await g.catalog()).k;
  for (const plan of ["dual", "history"]) {
    const result = await g.query({ ...input, plan }, scopes);
    const used =
      input.semantic === "off" ? "lexical" : plan === "dual" && reference.k === head ? "hnsw" : "diskann";
    expect(result.retrieval).toMatchObject({ requested: plan, used });
    expect(result.retrieval.fallback).toBeUndefined();
    expect(result.k).toBe(reference.k);
    expect(evidence(result)).toEqual(evidence(reference));
  }
  return reference;
}

const merge = { entity: "Avery", target: "Robin" };

scenario("native inverse traversal expands the frontier and reconciles an off-arc competitor", async (g) => {
  await fact(g, 1, "Avery", "Atlas");
  await fact(g, 2, "Robin", "Birch", { scope: "restricted", authority: 4 });
  await link(g, 3, [merge, { entity: "Atlas", target: "Zenith" }]);
  const request = { ...may, start: "Zenith", steps: [{ predicate: "employer", direction: "in" }] };
  expect((await g.path(request, visible)).paths[0]?.nodes).toEqual(["Zenith", "Robin"]);
  expect((await g.path(request, cleared)).paths).toHaveLength(0);
  const winning = await g.path({ ...request, start: "Birch", end: "Avery" }, cleared);
  expect(winning.paths[0]?.nodes).toEqual(["Birch", "Robin"]);
  expect(winning.paths[0]?.identity?.[0]?.subject).toBe("Avery");
  const old = await g.path({ ...request, k: 3 }, cleared);
  expect(old.paths).toHaveLength(0);
  const direct = await g.path(
    { ...request, start: "Avery", steps: [{ predicate: "employer", direction: "out" }] },
    cleared,
  );
  expect(direct.paths[0]?.nodes).toEqual(["Robin", "Birch"]);
});

scenario("a correction during encoding reuses the pinned projection on the history index", async (g) => {
  await fact(g, 1, "Avery", "Atlas");
  await link(g, 2, [merge]);
  const expected = await g.query({ ...may, ...dense }, visible);
  let calls = 0;
  const result = await g.query({ ...may, ...dense, plan: "dual" }, visible, async () => {
    calls++;
    await link(g, 3, [{ ...merge, action: "retract" }]);
  });
  expect(calls).toBe(1);
  expect(result.retrieval.used).toBe("diskann");
  expect(result.k).toBe(3);
  expect(evidence(result)).toEqual(evidence(expected));
  const latest = await g.query({ ...may, ...dense, plan: "dual" }, visible);
  expect(latest.hits[0]?.segments[0]?.version.subject).toBe("Avery");
});

scenario("unrelated redirects leave the full fact interval and lexical and dense plans intact", async (g) => {
  await fact(g, 1, "Dana", "Atlas");
  await link(g, 2, [{ ...merge, ...middle }]);
  for (const options of [lexical, dense]) {
    const response = await compare(g, { ...options, ...year });
    const segments = response.hits[0]!.segments;
    expect(segments).toHaveLength(1);
    expect(segments[0]!.version.identity).toBeUndefined();
    expect([segments[0]!.from, segments[0]!.to]).toEqual([Date.parse(year.from), Date.parse(year.to)]);
  }
});

scenario(
  "restricted endpoint redirects split intervals and expose canonical exact IDs only in scope",
  async (g) => {
    await fact(g, 1, "Avery", "Atlas");
    await link(
      g,
      2,
      [
        { ...merge, ...middle },
        { entity: "Atlas", target: "Zenith", ...middle },
      ],
      "restricted",
    );
    const full = await compare(g, { ...year, ...dense }, cleared);
    expect(full.hits).toHaveLength(2);
    const raw = full.hits.find((h) => h.segments[0]!.version.subject === "Avery")!;
    expect(raw.segments.map((s) => [s.from, s.to])).toEqual([
      [Date.parse(year.from), Date.parse(middle.validFrom)],
      [Date.parse(middle.validTo), Date.parse(year.to)],
    ]);
    const original = await compare(g, { ...year, ...dense });
    expect(original.hits).toHaveLength(1);
    expect(original.hits[0]!.segments[0]!.version.identity).toBeUndefined();
    for (const query of ["Robin", "Zenith"]) {
      const options = { ...may, semantic: "off", query };
      const mapped = await compare(g, options, cleared);
      expect(mapped.hits).toHaveLength(1);
      expect(mapped.hits[0]!.exact).toBe(true);
      const p = proof(mapped.hits[0]!.segments[0]!);
      expect(p).toMatchObject({
        subject: "Robin",
        value: { entity: "Zenith" },
        identity: { originalSubject: "Avery", originalValue: { entity: "Atlas" } },
      });
      expect(p.identity!.links).toHaveLength(2);
      expect(p.evidence[0]!.quote).not.toContain(query);
      expect((await compare(g, options)).hits).toEqual([]);
      expect((await compare(g, { ...options, k: 2 }, cleared)).hits).toEqual([]);
      expect((await compare(g, { ...options, at: middle.validTo }, cleared)).hits).toEqual([]);
    }
  },
);

scenario("a changing subject selector binds a different member and identity proof per window", async (g) => {
  await fact(g, 1, "Robin", "Atlas");
  await fact(g, 2, "Dana", "Birch");
  await link(g, 3, [
    { ...merge, validTo: middle.validFrom },
    { entity: "Avery", target: "Dana", ...middle },
  ]);
  const response = await compare(g, { ...year, ...dense, subject: "Avery" });
  const segments = response.hits.flatMap((h) => h.segments).sort((a, b) => a.from - b.from);
  expect(segments.map((s) => [s.version.subject, s.from, s.to])).toEqual([
    ["Robin", Date.parse(year.from), Date.parse(middle.validFrom)],
    ["Dana", Date.parse(middle.validFrom), Date.parse(middle.validTo)],
  ]);
  expect(segments.map((s) => s.version.identity!.links[0]!.subject)).toEqual(["Avery", "Avery"]);
  expect((await compare(g, { ...year, ...lexical, subject: "Avery" })).hits).toHaveLength(1);
});

scenario("unmatched authorities and withdrawals suppress redirected matches before ranking", async (g) => {
  await fact(g, 1, "Avery", "Atlas");
  await fact(g, 2, "Robin", "Birch", { authority: 2 });
  await fact(g, 3, "Dana", "Cedar");
  await link(g, 4, [merge], "restricted");
  expect((await compare(g, { ...may, ...lexical })).hits).toHaveLength(1);
  expect((await compare(g, { ...may, ...lexical, limit: 1 }, cleared)).hits).toEqual([]);
  const first = await compare(g, { ...may, ...dense, limit: 1, candidates: 1 }, cleared);
  expect(first.hits[0]!.segments[0]!.version.subject).toBe("Dana");
  await fact(g, 5, "Robin", "Birch", { authority: 3, action: "retract" });
  await g.embeddings.drain(64);
  expect((await compare(g, { ...may, ...lexical }, cleared)).hits).toEqual([]);
  const remaining = await compare(g, { ...may, ...dense }, cleared);
  expect(remaining.hits.map((h) => h.segments[0]!.version.subject)).toEqual(["Dana"]);
  expect((await compare(g, { ...may, ...dense, k: 5 }, cleared)).hits).toHaveLength(2);
});

scenario("set object redirects collapse members while retaining all source proofs", async (g) => {
  const predicate = "member";
  await fact(g, 1, "Team", "Atlas", { predicate });
  await fact(g, 2, "Team", "Birch", { predicate });
  await fact(g, 3, "Team", "Cedar", { predicate });
  await link(g, 4, [{ entity: "Atlas", target: "Birch" }]);
  const result = await compare(g, { ...may, ...dense, predicate });
  expect(result.disputes).toEqual([]);
  expect(result.hits).toHaveLength(2);
  const match = await compare(g, { ...may, ...lexical, predicate });
  expect(match.hits).toHaveLength(1);
  expect(match.hits[0]!.segments).toHaveLength(2);
  expect(
    match.hits[0]!.segments.every((s) => "entity" in s.version.value && s.version.value.entity === "Birch"),
  ).toBe(true);
  expect((await compare(g, { ...may, ...dense, predicate, k: 4 })).hits).toHaveLength(3);
});

scenario(
  "duplicates and an off-list conflicting alternative survive merge replay after redirect withdrawal",
  async (g) => {
    await fact(g, 1, "Avery", "Atlas");
    await fact(g, 2, "Avery", "Atlas");
    await fact(g, 3, "Robin", "Birch");
    await link(g, 4, [merge]);
    const q = { ...may, ...lexical, limit: 1 };
    const before = await compare(g, q);
    expect(before.hits[0]!.segments).toHaveLength(2);
    expect(before.disputes).toHaveLength(3);
    await link(g, 5, [{ ...merge, action: "retract" }]);
    expect((await compare(g, q)).disputes).toEqual([]);
    const replay = await compare(g, { ...q, k: 5 });
    expect(evidence(replay)).toEqual(evidence(before));
    const merged = await compare(g, { ...may, ...dense, k: 5 });
    expect(merged.hits).toHaveLength(2);
    expect(merged.disputes).toHaveLength(3);
    expect((await compare(g, { ...may, ...dense, k: 4 })).disputes).toEqual([]);
  },
);
