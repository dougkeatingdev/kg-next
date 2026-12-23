import { afterEach, expect, test } from "bun:test";
import { collect } from "../src/ask-retrieval";
import { askSchema } from "../src/ask-contracts";
import { Graph } from "../src/graph";

const scopes = ["public"];
const both = [...scopes, "private"];
const from = "2026-01-01",
  mid = "2026-06-01",
  to = "2027-01-01";
const query = { query: "Alpha", from, to, semantic: "off" };
const route = { start: "Alpha", end: "Delta", from, to };
let graph: Graph;
afterEach(async () => graph?.close());

type Row = [string, string, string?, string?, string?, boolean?];
async function publish(base: number, rows: Row[], scope = "public") {
  let text = "";
  const claims = rows.map(
    ([subject, entity, predicate = "link", validFrom = from, validTo = to, negative = false]) => {
      const start = text.length;
      text += subject + " " + predicate + " " + entity + "\n";
      return {
        subject,
        predicate,
        value: { entity },
        validFrom,
        validTo,
        start,
        end: text.length - 1,
        negative,
      };
    },
  );
  await graph.publish({
    operation: "put" + base,
    base,
    scope,
    source: { id: "s" + base, revision: "1", family: "test", text },
    claims,
  });
}
async function setup(rows: Row[]) {
  graph = await Graph.open({
    endpoint: "mem://",
    graph: "expansion",
    model: "offline",
    dimensions: 2,
    allowedScopes: scopes,
    inference: { embed: async () => [], extract: async () => [] },
  });
  await graph.release({
    operation: "release",
    base: 0,
    catalog: {
      mode: "fixed",
      predicates: [
        { id: "link", aliases: ["points"], inverse: "linked_by", kind: "entity", cardinality: "set" },
        { id: "owner", kind: "entity", cardinality: "one" },
      ],
    },
  });
  await publish(1, rows);
}

test("bidirectional layers intersect in time and obey grants, direction and predicate filters", async () => {
  await setup([
    ["Alpha", "Beta"],
    ["Beta", "Gamma", "link", mid],
    ["Delta", "Gamma"],
    ["Alpha", "Old", "link", from, mid],
    ["Old", "Delta", "link", mid],
  ]);
  await publish(2, [["Alpha", "Delta", "owner"]], "private");
  expect((await graph.path(route, both)).paths[0]?.nodes).toEqual(["Alpha", "Delta"]);
  const paths = await graph.path({ ...route, allow: ["points", "owner"], deny: ["owner"] }, both);
  expect(paths.partial).toBeFalse();
  expect(paths.paths.map((p) => p.nodes)).toEqual([["Alpha", "Beta", "Gamma", "Delta"]]);
  expect(paths.paths[0]?.from).toBe(Date.parse(mid));
  for (const extra of [{ maxHops: 2 }, { direction: "out" }, { to: mid }])
    expect(await graph.path({ ...route, ...extra }, scopes)).toMatchObject({ paths: [], partial: false });
  expect((await graph.path({ ...route, k: 2 }, both)).paths[0]?.edges).toHaveLength(3);
  expect((await graph.path({ ...route, start: "Unknown", end: "Unknown" }, both)).paths).toEqual([]);
});

test("text hits stay unchanged while whole cited chains expand only within the seed interval", async () => {
  await setup([
    ["Alpha", "Beta", "link", mid],
    ["Beta", "Gamma"],
    ["Gamma", "Delta"],
    ["Beta", "Old", "link", from, mid],
    ["Beta", "False", "link", from, to, true],
  ]);
  await publish(2, [["Beta", "Hidden"]], "private");
  const original = await graph.query(query, scopes);
  const expanded = await graph.query({ ...query, expand: { hops: 2 } }, scopes);
  expect(expanded.hits).toEqual(original.hits);
  expect(expanded.expansion?.paths.map((p) => p.nodes)).toEqual([
    ["Alpha", "Beta", "Gamma"],
    ["Alpha", "Beta", "Gamma", "Delta"],
  ]);
  expect(expanded.expansion?.paths.every((p) => p.from === Date.parse(mid))).toBeTrue();
  const answer = await graph.ask({ question: "Find Alpha", from, to, expand: { hops: 2 } }, scopes);
  expect(answer.citations.map((c) => c.quote)).toContain("Gamma link Delta");
  expect(answer.citations.every((c) => c.from === Date.parse(mid))).toBeTrue();
  for (const extra of [
    { subject: "Alpha" },
    { predicate: "link" },
    { throughout: true },
    { query: undefined },
    { expand: { hops: 3 } },
  ])
    await expect(graph.query({ ...query, expand: { hops: 1 }, ...extra }, scopes)).rejects.toThrow();
});

test("redirects only bridge a chain while authorized and effective", async () => {
  await setup([
    ["Alpha", "Beta"],
    ["Alias", "Delta"],
  ]);
  await graph.identify(
    {
      operation: "redirect",
      base: 2,
      scope: "private",
      source: { id: "map", revision: "1", family: "registry", text: "Alias is Beta" },
      links: [{ entity: "Alias", kind: "redirect", target: "Beta", start: 0, end: 13, validFrom: mid }],
    },
    both,
  );
  expect((await graph.path(route, scopes)).paths).toEqual([]);
  const result = await graph.path({ ...route, direction: "out" }, both);
  expect(result.paths[0]?.from).toBe(Date.parse(mid));
  expect(result.paths[0]?.edges[1]?.version.identity?.links[0]?.subject).toBe("Alias");
  expect((await graph.query({ ...query, expand: { hops: 1 } }, both)).expansion?.paths[0]?.from).toBe(
    Date.parse(mid),
  );
});

test("disputed neighbors never become hops, and ask preserves their alternative proofs", async () => {
  await setup([
    ["Alpha", "Beta"],
    ["Beta", "Delta", "owner"],
  ]);
  await publish(2, [["Beta", "Other", "owner"]], "private");
  expect((await graph.path(route, both)).paths).toEqual([]);
  const answer = await graph.ask({ question: "Find Alpha", from, to, expand: { hops: 1 } }, both);
  expect(answer.status).toBe("conflict");
  expect(answer.citations.map((c) => c.quote)).toEqual(
    expect.arrayContaining(["Beta owner Delta", "Beta owner Other"]),
  );
});

test("oversized layers never claim a shortest result and expansion fanout stays bounded", async () => {
  await setup(Array.from({ length: 201 }, (_, i) => ["Alpha", "N" + i]));
  expect(await graph.path({ ...route, end: "N1" }, scopes)).toMatchObject({
    paths: [],
    partial: true,
    visited: 200,
  });
  const result = await graph.query({ ...query, expand: { hops: 2, seeds: 1, fanout: 2 } }, scopes);
  expect(result.expansion?.partial).toBeTrue();
  expect(result.expansion?.visited).toBeLessThanOrEqual(200);
  expect(result.expansion?.paths.length).toBeLessThanOrEqual(2);
});

test("inverse allow filters reverse only the selected relation, and ordered disputes include unseen objects", async () => {
  await setup([
    ["Beta", "Alpha"],
    ["Gamma", "Beta"],
    ["Beta", "Delta", "owner"],
  ]);
  await publish(2, [["Beta", "Other", "owner"]], "private");
  const q = { ...route, end: "Gamma", allow: ["linked_by"], direction: "out" };
  expect((await graph.path(q, scopes)).paths[0]?.nodes).toEqual(["Alpha", "Beta", "Gamma"]);
  expect((await graph.path({ ...q, direction: "in" }, scopes)).paths).toEqual([]);
  expect(
    (await graph.query({ ...query, expand: { hops: 1, allow: ["linked_by"] } }, scopes)).expansion?.paths[0]
      ?.nodes,
  ).toEqual(["Alpha", "Beta", "Gamma"]);
  const alternatives: unknown[] = [];
  const paths = await graph.path(
    { start: "Delta", from, to, steps: [{ predicate: "owner", direction: "in" }] },
    both,
    { progress: { visited: 0 }, onDispute: (s) => alternatives.push(s.version.value) },
  );
  expect(paths.paths).toHaveLength(0);
  expect(alternatives).toEqual(expect.arrayContaining([{ entity: "Delta" }, { entity: "Other" }]));
});

test("alternate search terms share a single edge budget and keep their direct hits", async () => {
  await setup(Array.from({ length: 201 }, (_, i) => ["Hub", "N" + i]));
  const result = await collect(
    graph,
    askSchema.parse({ question: "Find N1", expand: { hops: 2 } }),
    {
      intent: "search",
      terms: ["N1", "N2", "N3"],
      mention: null,
      steps: [],
      at: null,
      from: null,
      to: null,
      asOf: null,
    },
    scopes,
    { k: 2, from: Date.parse(from), to: Date.parse(to), scalarEnd: false },
    async () => {},
    false,
  );
  expect(result.reads).toHaveLength(3);
  expect(result.visited).toBe(200);
  expect(result.partial).toBeTrue();
  expect(result.candidates.filter((c) => c.relevance >= 1).map((c) => c.edges[0]!.version.value)).toEqual([
    { entity: "N1" },
    { entity: "N2" },
    { entity: "N3" },
  ]);
});
