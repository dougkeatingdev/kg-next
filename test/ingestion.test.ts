import { afterEach, expect, test } from "bun:test";
import { Graph, proof } from "../src/graph";
import { mkdtemp, rm } from "node:fs/promises";
import { subjectTag } from "../src/removal";
import type { Inference } from "../src/types";

const allowed = ["public"];
const other = ["restricted"];
const quote = "Alice works for Acme";
const validFrom = "2026-01-01";
const point = { at: "2026-05-01", subject: "Alice" };
const predicate = { id: "employer", kind: "entity", cardinality: "one" };
const release = { operation: "catalog", base: 0, catalog: { mode: "fixed", predicates: [predicate] } };
const source = { id: "notice", revision: "1", family: "registry", text: quote };
const request = { operation: "stage-one", scope: "public", source, validFrom };

const extract: Inference["extract"] = async (text) => {
  const start = text.indexOf(quote);
  if (start < 0) throw new Error("sensitive-provider-body");
  return [
    {
      subject: "Alice",
      predicate: "employer",
      value: { entity: "Acme" },
      negative: false,
      start,
      end: start + quote.length,
      quote,
      validFrom: null,
      validTo: null,
    },
  ];
};
let graph: Graph | undefined;
afterEach(async () => {
  await graph?.close();
  graph = undefined;
});
async function setup(provider = extract) {
  graph = await Graph.open({
    graph: "ingestion",
    endpoint: "mem://",
    model: "fixture",
    dimensions: 2,
    allowedScopes: [],
    documentScopes: allowed,
    inference: { extract: provider, embed: async (texts) => texts.map(() => [1, 0]) },
  });
  await graph.release(release);
  return graph;
}

test("automatic ingestion is idempotent and carries evidence through a redirect and a two-hop path", async () => {
  let requests = 0;
  const g = await setup(async (...args) => {
    requests++;
    return extract(...args);
  });
  const receipt = await g.ingestDocument(request, allowed);
  expect(receipt.status).toBe("published");
  expect(await g.ingestDocument(request, allowed)).toEqual(receipt);
  expect(requests).toBe(1);
  const text = "org-7 employs under Apex";
  await g.publish({
    base: 2,
    operation: "company",
    scope: "public",
    source: { ...source, id: "company", text },
    claims: [
      {
        subject: "org-7",
        predicate: "employer",
        value: { entity: "Apex" },
        validFrom,
        start: 0,
        end: text.length,
      },
    ],
  });
  const mapping = "Acme is org-7";
  const redirect = {
    entity: "Acme",
    kind: "redirect",
    target: "org-7",
    start: 0,
    end: mapping.length,
    validFrom: "2026-03-15",
    validTo: "2026-06-01",
  };
  await g.identify(
    {
      operation: "connect",
      base: 3,
      scope: "public",
      source: { ...source, id: "map", text: mapping },
      links: [redirect],
    },
    allowed,
  );
  const path = {
    start: "Alice",
    end: "Apex",
    from: "2026-01-01",
    to: "2027-01-01",
    steps: Array(2).fill({ predicate: "employer", direction: "out" }),
  };
  expect((await g.path({ ...path, k: 3 }, allowed)).paths).toHaveLength(0);
  const results = (await g.path(path, allowed)).paths;
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({
    from: Date.parse(redirect.validFrom),
    to: Date.parse(redirect.validTo),
    nodes: ["Alice", "org-7", "Apex"],
  });
  const edge = proof(results[0]!.edges[0]!);
  expect(edge.identity?.links[0]!.evidence[0]!.quote).toBe(mapping);
  expect(edge.evidence[0]?.document).toMatchObject({ index: 0, chunks: [0], objectMention: "Acme" });
});

test("ambiguous document names require a reviewed binding with the original mention and offsets", async () => {
  const g = await setup();
  await g.identify(
    {
      operation: "names",
      base: 1,
      scope: "public",
      source: { ...source, id: "names" },
      links: ["person-A", "person-B"].map((entity) => ({
        kind: "alias",
        entity,
        target: "Alice",
        validFrom,
        start: 0,
        end: 5,
      })),
    },
    allowed,
  );
  const res = await g.ingestDocument(request, allowed);
  if (res.status !== "review") throw new Error("Unexpected automatic publication");
  expect(res.bindings[0]?.candidates).toEqual(["person-A", "person-B"]);
  expect((await g.query(point, allowed)).hits).toHaveLength(0);
  const commit = { operation: "review", base: 2, stage: res.draft.stage };
  await expect(g.commitDocument(commit, allowed)).rejects.toThrow("alias");
  const selections = [{ index: 0, subjectId: "person-B" }];
  await expect(g.commitDocument({ ...commit, selections }, allowed)).rejects.toThrow("reviewer");
  await g.commitDocument({ ...commit, selections, reviewer: "editor" }, allowed);
  const hit = await g.query({ ...point, subject: "person-B" }, allowed);
  expect(hit.hits[0]!.segments[0]!.version.evidence[0]).toMatchObject({
    quote,
    start: 0,
    end: quote.length,
    document: { subjectMention: "Alice", reviewer: "editor" },
  });
});

test("restart retains pending and committed stages, removal deletes linked data and raw drafts", async () => {
  const root = await mkdtemp("test/indexed-doc-");
  const options = {
    graph: "doc_disk",
    endpoint: "surrealkv://" + root + "/store",
    dimensions: 2,
    model: "fixture",
    allowedScopes: [],
    inference: { extract, embed: async () => [] },
    documentScopes: allowed,
  };
  let g: Graph | undefined;
  try {
    g = await Graph.open(options);
    await g.release(release);
    const a = await g.stageDocument(request, allowed);
    const b = await g.stageDocument(
      { ...request, operation: "extra", source: { ...source, id: "unpublished" } },
      allowed,
    );
    const commit = { stage: a.stage, operation: "reviewed", base: 1 };
    await g.commitDocument(commit, allowed);
    const names = {
      operation: "link",
      base: 2,
      scope: "public",
      source: { ...source, id: "names" },
      links: [{ kind: "alias", entity: "Alice", target: "A", validFrom, start: 0, end: 5 }],
    };
    await g.identify(names, allowed);
    await g.close();
    g = await Graph.open({ ...options, inference: undefined });
    expect((await g.document({ stage: a.stage }, allowed)).committed).toBe(2);
    expect((await g.document({ stage: b.stage }, allowed)).proposals).toHaveLength(1);
    await g.close();
    const removalsFile = root + "/removal.json";
    await Bun.write(
      removalsFile,
      JSON.stringify({ format: "kg-removal-v1", graph: options.graph, tags: [subjectTag("Alice")] }),
    );
    g = await Graph.open({ ...options, removalsFile });
    for (const stage of [a.stage, b.stage])
      await expect(g.document({ stage }, allowed)).rejects.toThrow("unavailable");
    for (const table of [
      "kg_source",
      "kg_document",
      "kg_assertion",
      "kg_identity",
      "kg_search",
      "kg_observation",
    ]) {
      const [remaining] = await g.db.query<[unknown[]]>("SELECT id FROM " + table);
      expect(remaining).toHaveLength(0);
    }
    await expect(g.stageDocument(request, allowed)).rejects.toThrow("removal");
    await expect(g.identify(names, allowed)).rejects.toThrow("removed");
  } finally {
    await g?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 20_000);

test("caller scope and model submission scope are checked before extraction, read and commit are scoped", async () => {
  let calls = 0;
  const g = await setup(async (...args) => {
    calls++;
    return extract(...args);
  });
  await expect(g.stageDocument(request, other)).rejects.toThrow();
  await expect(g.stageDocument({ ...request, scope: "restricted" }, other)).rejects.toThrow();
  expect(calls).toBe(0);
  const { stage } = await g.stageDocument(request, allowed);
  expect(calls).toBe(1);
  await expect(g.stageDocument(request, other)).rejects.toThrow();
  await expect(g.document({ stage }, other)).rejects.toThrow();
  await expect(g.commitDocument({ stage, operation: "commit", base: 1 }, other)).rejects.toThrow();
  expect((await g.catalog()).k).toBe(1);
  expect((await g.document({ stage }, allowed)).proposals).toHaveLength(1);
});

test("same-operation staging coalesces, rejects changes and stays immutable through publication", async () => {
  let calls = 0;
  const g = await setup(async (...args) => {
    calls++;
    await Bun.sleep(10);
    return extract(...args);
  });
  const [a, b] = await Promise.all([g.stageDocument(request, allowed), g.stageDocument(request, allowed)]);
  expect(a).toEqual(b);
  expect(a).toMatchObject({ base: 1, scope: "public", failures: [] });
  const { stage } = a;
  expect(a.proposals[0]).toMatchObject({ quote, validFrom, start: 0, end: quote.length });
  expect(await g.stageDocument(request, allowed)).toEqual(a);
  await expect(
    g.stageDocument({ ...request, source: { ...source, text: quote + "!" } }, allowed),
  ).rejects.toThrow();
  expect(calls).toBe(1);
  expect((await g.query(point, allowed)).hits).toHaveLength(0);
  const commit = { operation: "commit", base: 1, stage };
  const receipt = await g.commitDocument(commit, allowed);
  expect(receipt).toMatchObject({ k: 2, created: 1 });
  expect(await g.commitDocument(commit, allowed)).toEqual(receipt);
  await expect(g.commitDocument({ ...commit, operation: "second", base: 2 }, allowed)).rejects.toThrow();
  expect((await g.catalog()).k).toBe(2);
  expect((await g.document({ stage }, allowed)).proposals).toEqual(a.proposals);
  expect((await g.query({ ...point, k: 1 }, allowed)).hits).toHaveLength(0);
  const current = await g.query({ ...point, k: 2 }, allowed);
  expect(current.hits).toHaveLength(1);
  const result = proof(current.hits[0]!.segments[0]!);
  expect(result.value).toEqual({ entity: "Acme" });
  expect(result.evidence[0]).toMatchObject({ start: 0, end: quote.length, quote });
  expect((await g.query(point, other)).hits).toHaveLength(0);
});

test("failed chunks require explicit review and selected evidence uses absolute offsets", async () => {
  const g = await setup();
  const text = "x".repeat(256) + quote;
  const staged = await g.stageDocument(
    { ...request, source: { ...source, text }, chunkSize: 256, overlap: 0 },
    allowed,
  );
  expect(staged.failures).toHaveLength(1);
  expect(JSON.stringify(staged)).not.toContain("sensitive-provider-body");
  expect(staged.proposals[0]).toMatchObject({ start: 256, end: text.length });
  const commit = { operation: "commit", base: 1, stage: staged.stage };
  await expect(g.commitDocument(commit, allowed)).rejects.toThrow();
  await expect(g.commitDocument({ ...commit, selections: [{ index: 1 }] }, allowed)).rejects.toThrow();
  await expect(
    g.commitDocument({ ...commit, selections: [{ index: 0 }, { index: 0 }] }, allowed),
  ).rejects.toThrow();
  expect((await g.catalog()).k).toBe(1);
  expect(await g.commitDocument({ ...commit, selections: [{ index: 0 }] }, allowed)).toMatchObject({
    k: 2,
    created: 1,
  });
  const hit = (await g.query(point, allowed)).hits[0]!;
  expect(proof(hit.segments[0]!).evidence[0]).toMatchObject({ start: 256, end: text.length, quote });
});

test("undated proposals need reviewed validity and respect an exclusive end", async () => {
  const g = await setup();
  const { stage } = await g.stageDocument({ ...request, validFrom: undefined }, allowed);
  const commit = { operation: "commit", base: 1, stage };
  await expect(g.commitDocument(commit, allowed)).rejects.toThrow();
  await expect(g.commitDocument({ ...commit, selections: [{ index: 0 }] }, allowed)).rejects.toThrow();
  const validTo = "2026-06-01";
  await g.commitDocument({ ...commit, selections: [{ index: 0, validFrom, validTo }] }, allowed);
  expect((await g.query(point, allowed)).hits).toHaveLength(1);
  expect((await g.query({ ...point, at: validTo }, allowed)).hits).toHaveLength(0);
  expect((await g.document({ stage }, allowed)).proposals[0]!.validFrom).toBeNull();
});

test("an unrelated publication permits explicit rebasing, a changed catalog requires restaging", async () => {
  const g = await setup();
  const { stage } = await g.stageDocument(request, allowed);
  const pending = await g.stageDocument(
    { ...request, operation: "stage-two", source: { ...source, id: "other" } },
    allowed,
  );
  const text = "Bob works for Birch";
  await g.publish({
    operation: "unrelated",
    base: 1,
    scope: "public",
    source: { ...source, id: "bob", text },
    claims: [
      {
        subject: "Bob",
        predicate: "employer",
        value: { entity: "Birch" },
        validFrom,
        start: 0,
        end: text.length,
      },
    ],
  });
  const commit = { operation: "commit", stage, base: 1 };
  await expect(g.commitDocument(commit, allowed)).rejects.toThrow();
  expect(await g.commitDocument({ ...commit, base: 2 }, allowed)).toMatchObject({ k: 3, created: 1 });
  await g.release({
    ...release,
    base: 3,
    operation: "catalog-two",
    catalog: { mode: "fixed", predicates: [predicate, { ...predicate, id: "parent" }] },
  });
  await expect(
    g.commitDocument({ operation: "second", stage: pending.stage, base: 4 }, allowed),
  ).rejects.toThrow();
  expect((await g.catalog()).k).toBe(4);
});
