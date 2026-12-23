import { afterEach, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { Graph } from "../src/graph";
import { api } from "../src/http";

let graph: Graph | undefined;
afterEach(async () => {
  await graph?.close();
  graph = undefined;
});

async function client(readersFile?: string) {
  graph = await Graph.open({
    graph: "schema_http",
    endpoint: "mem://",
    dimensions: 2,
    model: "offline",
    allowedScopes: [],
  });
  const admin = randomUUID();
  const handle = api(graph, { admin, readersFile });
  function request(route: string, body?: unknown, scopes = "public", token = admin) {
    return handle(
      new Request("http://localhost/v1/" + route, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
          "X-KG-Scopes": scopes,
        },
        body: JSON.stringify(body),
      }),
    );
  }
  async function send(route: string, body?: unknown, scopes?: string) {
    const response = await request(route, body, scopes);
    expect(response.status).toBe(200);
    return (await response.json()) as any;
  }
  return { request, send };
}

const predicate = "OWNER";
const term = { predicate };
const profile = {
  subjectKey: "id",
  rows: [
    { id: 1, active: false },
    { id: 2, active: true },
  ],
};
const evaluation = {
  operation: "score",
  base: 0,
  predicate,
  reviewer: "owner",
  dataset: "synthetic",
  labels: [{ observation: "a".repeat(64), correct: true }],
};

test("schema routes require administrator access even for a reader of the requested scope", async () => {
  const reader = randomUUID();
  const readersFile = "test/.schema-grants-" + randomUUID() + ".json";
  const tokenHash = createHash("sha256").update(reader).digest("hex");
  await Bun.write(readersFile, JSON.stringify([{ tokenHash, scopes: ["public"], epoch: 1 }]));
  try {
    const { request } = await client(readersFile);
    expect((await request("query", {}, "public", reader)).status).toBe(200);
    for (const [route, body] of Object.entries({
      audits: undefined,
      profile,
      explore: {},
      discover: {},
      align: term,
      evaluate: evaluation,
      monitor: term,
      rollback: {},
    })) {
      expect((await request("schema/" + route, body, "public", reader)).status).toBe(403);
    }
  } finally {
    await unlink(readersFile);
  }
});

test("schema profiling and audits are read-only, explicit and default scopes must be granted", async () => {
  const { request, send } = await client();
  expect(await send("schema/audits")).toMatchObject({ audits: [] });
  const result = await send("schema/profile", profile);
  expect(result.rows).toBe(2);
  expect(result.fields).toContainEqual(expect.objectContaining({ key: "active", distinct: 2, nonNull: 2 }));
  expect((await request("schema/profile", { rows: [] })).status).toBe(400);
  for (const [route, body] of Object.entries({
    explore: term,
    discover: term,
    align: term,
    evaluate: evaluation,
  })) {
    expect((await request("schema/" + route, { ...body, scope: "staff" })).status).toBe(403);
    expect((await request("schema/" + route, body, "staff")).status).toBe(403);
  }
  expect((await send("catalog")).k).toBe(0);
});

function catalog(base: number, aliases: string[]) {
  return {
    base,
    operation: "catalog" + base,
    catalog: { mode: "seeded", predicates: [{ id: "owner", aliases, kind: "entity", cardinality: "one" }] },
  };
}

function publication(base: number, scope: string, entity: string) {
  const text = "Mill is owned by " + entity;
  return {
    operation: "claim" + base,
    base,
    scope,
    source: { id: scope, revision: "1", family: scope, text },
    claims: [
      {
        predicate,
        subject: "Mill",
        value: { entity },
        start: 0,
        end: text.length,
        validFrom: "2026-01-01",
        validTo: "2027-01-01",
      },
    ],
  };
}

test("case variants stay provisional until alias approval and enter verified search only after replay", async () => {
  const { request, send } = await client();
  await send("catalog", catalog(0, []));
  const source = publication(1, "public", "Atlas");
  await send("publish", source);
  await send("publish", publication(2, "staff", "Hidden"), "staff");
  const query = { at: "2026-05-01", subject: "Mill", query: "Atlas", semantic: "off" };
  expect((await send("query", query)).hits).toEqual([]);

  const page = await send("schema/explore", {
    predicate,
    at: query.at,
    subject: query.subject,
    query: "Atlas",
    limit: 1,
  });
  expect(page).toMatchObject({ k: 3, provisional: true, total: 1 });
  expect(page.observations).toHaveLength(1);
  const observation = page.observations[0];
  expect(observation).toMatchObject({
    scope: "public",
    k: 2,
    quote: source.source.text,
    claim: { predicate },
  });
  expect(observation.uid).toMatch(/^[a-f0-9]{64}$/);
  expect((await send("schema/explore", { offset: 1 })).observations).toEqual([]);
  expect((await send("schema/explore", { at: "2027-01-01" })).total).toBe(0);
  expect((await send("schema/explore", { scope: "staff" }, "staff")).observations[0].quote).toContain(
    "Hidden",
  );

  const discovery = await send("schema/discover", term);
  expect(discovery.k).toBe(3);
  expect(discovery.candidates).toHaveLength(1);
  expect(discovery.candidates[0]).toMatchObject({ predicate, subjects: 1 });
  const suggested = expect.objectContaining({ id: "owner" });
  expect(discovery.candidates[0].alternatives).toContainEqual(suggested);
  const alignment = await send("schema/align", term);
  expect(alignment.advisory).toBe(true);
  expect(alignment.alternatives).toContainEqual(suggested);
  expect([403, 503]).toContain((await request("schema/align", { ...term, useModel: true })).status);
  for (const result of [page, discovery, alignment]) expect(JSON.stringify(result)).not.toContain("Hidden");

  await send("catalog", catalog(3, [predicate]));
  expect((await send("schema/explore", {})).total).toBe(0);
  expect((await send("schema/discover", {})).candidates).toEqual([]);
  expect((await send("query", query)).hits).toEqual([]);
  await send("replay", { base: 4, operation: "replay", observation: observation.uid });
  const verified = await send("query", query);
  expect(verified.k).toBe(5);
  expect(verified.hits).toHaveLength(1);
  expect(verified.hits[0].segments[0]).toMatchObject({ predicate: "owner", value: { entity: "Atlas" } });
  expect((await send("query", { ...query, k: 4 })).hits).toEqual([]);
  const historic = await send("schema/explore", { k: 3 });
  expect(historic).toMatchObject({ k: 3, total: 1, provisional: true });
  expect(historic.observations[0].uid).toBe(observation.uid);
  expect((await send("schema/discover", { k: 3 })).candidates[0].predicate).toBe(predicate);
  expect((await send("schema/explore", {})).observations).toEqual([]);
});
