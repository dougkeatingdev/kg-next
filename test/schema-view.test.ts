import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { explorer } from "../src/explorer";
import { Graph } from "../src/graph";
import { api } from "../src/http";

const admin = randomUUID();
const reader = randomUUID();
const readersFile = "test/.schema-view-" + randomUUID() + ".json";
const at = "2026-05-01";
const view = { at, entities: ["Avery"] };
let graph: Graph;

beforeEach(async () => {
  graph = await Graph.open({
    graph: "schema_view",
    endpoint: "mem://",
    dimensions: 2,
    model: "offline",
    allowedScopes: [],
  });
});

afterEach(async () => {
  await graph.close();
});

function request(body: unknown, token?: string, path = "/v1/schema/view") {
  return new Request("http://localhost" + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-KG-Scopes": "public,staff",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function ok(response: Response) {
  expect(response.status).toBe(200);
  return (await response.json()) as any;
}

function release(base: number, ids: string[]) {
  return graph.release({
    base,
    operation: "catalog-" + base,
    catalog: {
      mode: "fixed",
      predicates: ids.map((id) => ({ id, kind: "entity", cardinality: "one" })),
    },
  });
}

test("admin sees the catalog at the requested revision even with no selected entities", async () => {
  const handle = api(graph, { admin });
  await release(0, ["owner"]);
  await release(1, ["owner", "manager"]);
  const body = { at, entities: [] };
  const old = await ok(await handle(request({ ...body, k: 1 }, admin)));
  expect(old).toMatchObject({ catalog: { mode: "fixed", predicates: [{ id: "owner" }] }, memberships: [] });
  expect(old.catalog.predicates).toHaveLength(1);
  const current = await ok(await handle(request(body, admin)));
  expect(current.catalog.predicates).toContainEqual(expect.objectContaining({ id: "manager" }));
  expect((await handle(request({ ...body, k: 3 }, admin))).status).toBe(404);
  expect((await handle(request({ entities: [] }, admin))).status).toBe(400);
  expect((await handle(request({ ...body, entities: Array(1001).fill("Avery") }, admin))).status).toBe(400);
});

function addType(base: number, scope: string, target: string) {
  const text = "Avery is a " + target;
  return graph.identify(
    {
      base,
      operation: "type-" + base,
      scope,
      source: { id: "registry-" + base, family: "registry", revision: "1", text },
      links: [
        {
          entity: "Avery",
          kind: "type",
          target,
          start: 0,
          end: text.length,
          validFrom: at,
          validTo: "2026-05-02",
        },
      ],
    },
    [scope],
  );
}

test("types follow canonical entities only at revisions that include the redirect", async () => {
  await release(0, ["owner"]);
  await addType(1, "public", "Engineer");
  const text = "Avery is P-1";
  await graph.identify(
    {
      base: 2,
      operation: "redirect",
      scope: "public",
      source: { id: "registry-2", family: "registry", revision: "1", text },
      links: [
        { entity: "Avery", kind: "redirect", target: "P-1", start: 0, end: text.length, validFrom: at },
      ],
    },
    ["public"],
  );
  const read = async (k: number) =>
    (await graph.schemaView({ at, k, entities: ["Avery", "P-1"] }, ["public"])).memberships;
  const type = { type: "Engineer", from: Date.parse(at), to: Date.parse("2026-05-02") };
  expect(await read(2)).toEqual([{ ...type, entity: "Avery" }]);
  expect(await read(3)).toEqual([{ ...type, entity: "P-1" }]);
});

test("reader sees only granted types at the query snapshot even with a broader scopes header", async () => {
  const handle = api(graph, { admin, readersFile });
  const tokenHash = createHash("sha256").update(reader).digest("hex");
  const grant = (epoch: number) =>
    Bun.write(readersFile, JSON.stringify([{ tokenHash, scopes: ["public"], epoch }]));
  await grant(1);
  try {
    await release(0, ["owner"]);
    await addType(1, "staff", "Manager");
    const { snapshot } = await ok(await handle(request({ at }, reader, "/v1/query")));
    expect(snapshot).toBeString();
    await addType(2, "public", "Engineer");
    const full = await ok(await handle(request(view, admin)));
    expect(full.memberships).toContainEqual(expect.objectContaining({ type: "Manager" }));
    const read = (extra: object = {}) => handle(request({ ...view, ...extra }, reader));
    expect(await ok(await read())).toEqual({
      memberships: [
        { entity: "Avery", type: "Engineer", from: Date.parse(at), to: Date.parse("2026-05-02") },
      ],
    });
    expect(await ok(await read({ snapshot }))).toEqual({ memberships: [] });
    expect(await ok(await read({ at: "2026-05-02" }))).toEqual({ memberships: [] });
    expect(await ok(await read({ entities: ["Other"] }))).toEqual({ memberships: [] });
    expect((await read({ k: 2 })).status).toBe(403);
    expect((await read({ asOf: at })).status).toBe(403);
    expect((await handle(request({}, reader, "/v1/schema/discover"))).status).toBe(403);
    await grant(2);
    expect((await read({ snapshot })).status).toBe(400);
  } finally {
    await unlink(readersFile);
  }
});

test("anonymous sample schema is isolated from the authenticated live route", async () => {
  await release(0, ["live_only"]);
  const site = explorer({ "/": "", "/explorer.js": "", "/explorer.css": "" }, api(graph, { admin }));
  try {
    const sample = await ok(await site.fetch(request(view, undefined, "/sample/schema/view")));
    expect(sample.catalog.predicates).toContainEqual(expect.objectContaining({ id: "operator" }));
    expect(JSON.stringify(sample)).not.toContain("live_only");
    expect((await site.fetch(request(view))).status).toBe(401);
    expect((await site.fetch(request({}, undefined, "/sample/schema/discover"))).status).toBe(401);
  } finally {
    await site.close();
  }
});
