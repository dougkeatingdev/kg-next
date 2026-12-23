import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { Graph } from "../src/graph";
import { api } from "../src/http";

test("readers can replay identity snapshots and see citations without private document metadata", async () => {
  const reader = randomUUID(),
    admin = randomUUID();
  const readersFile = "test/.grants-" + randomUUID() + ".json";
  const quote = "Avery works for Northstar.";
  const scope = "public",
    validFrom = "2026-01-01",
    at = "2026-05-01";
  const g = await Graph.open({
    graph: "identity_http",
    endpoint: "mem://",
    model: "fixture",
    dimensions: 2,
    allowedScopes: [],
    documentScopes: [scope],
    inference: {
      embed: async () => [],
      extract: async () => [
        {
          subject: "Avery",
          predicate: "employer",
          value: { entity: "Northstar" },
          quote,
          start: 0,
          end: quote.length,
          negative: false,
          validFrom: null,
          validTo: null,
        },
      ],
    },
  });
  const handle = api(g, { admin, readersFile });
  const call = (token: string, route: string, body: unknown, scopes = "public,restricted") =>
    handle(
      new Request("http://localhost/v1/" + route, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
          "X-KG-Scopes": scopes,
        },
        body: JSON.stringify(body),
      }),
    );
  const post = async (token: string, route: string, body: unknown) => {
    const res = await call(token, route, body);
    expect(res.status).toBe(200);
    return (await res.json()) as any;
  };
  try {
    await Bun.write(
      readersFile,
      JSON.stringify([
        {
          tokenHash: createHash("sha256").update(reader).digest("hex"),
          scopes: [scope],
          epoch: 1,
        },
      ]),
    );
    for (const route of [
      "entities/links",
      "documents/ingest",
      "documents/stage",
      "documents/get",
      "documents/commit",
    ]) {
      expect((await call(reader, route, {})).status).toBe(403);
    }
    await post(admin, "catalog", {
      operation: "catalog",
      base: 0,
      catalog: { mode: "fixed", predicates: [{ id: "employer", kind: "entity", cardinality: "one" }] },
    });
    const resolve = { at, mention: "Avery" };
    const initial = await post(reader, "entities/resolve", resolve);
    expect(initial.windows[0].status).toBe("unknown");
    expect(initial.k).toBeUndefined();
    expect((await call(reader, "entities/resolve", { ...resolve, k: 1 })).status).toBe(403);
    const source = { id: "directory", revision: "1", family: "registry", text: quote };
    for (const [base, domain, entity] of [
      [1, scope, "person-1"],
      [2, "restricted", "private-id"],
    ] as const) {
      await post(admin, "entities/links", {
        operation: "names-" + base,
        base,
        scope: domain,
        source,
        links: [{ entity, kind: "alias", target: "Avery", validFrom, start: 0, end: 5 }],
      });
    }
    const visible = await post(reader, "entities/resolve", resolve);
    expect(visible.windows[0].status).toBe("resolved");
    expect(JSON.stringify(visible)).not.toContain("private-id");
    expect((await post(admin, "entities/resolve", resolve)).windows[0].status).toBe("ambiguous");
    expect(
      (await post(reader, "entities/resolve", { ...resolve, snapshot: initial.snapshot })).windows,
    ).toEqual(initial.windows);
    const input = { operation: "notice", scope, source: { ...source, id: "notice" }, validFrom };
    const { draft, bindings } = await post(admin, "documents/ingest", input);
    expect(bindings[0].candidates).toEqual(["person-1"]);
    const stage = draft.stage;
    expect((await call(admin, "documents/get", { stage }, "restricted")).status).toBe(404);
    await post(admin, "documents/commit", {
      operation: "confirm",
      base: 3,
      stage,
      reviewer: "editor-seven",
      selections: [{ index: 0, subjectId: "person-1" }],
    });
    expect((await post(admin, "documents/get", { stage })).committed).toBe(4);
    const query = { at, subject: "person-1" };
    expect((await post(admin, "query", query)).hits[0].segments[0].evidence[0].document.stage).toBe(stage);
    const hit = await post(reader, "query", query);
    expect(hit.hits[0].segments[0].evidence[0].quote).toBe(quote);
    const neighbor = await post(reader, "entities/resolve", {
      ...resolve,
      neighbor: { entity: "Northstar", predicate: "employer", direction: "out" },
    });
    expect(neighbor.windows[0].candidates[0].neighbor.evidence[0].quote).toBe(quote);
    const path = await post(reader, "paths", {
      at,
      start: "person-1",
      steps: [{ predicate: "employer", direction: "out" }],
    });
    expect(path.paths[0].edges[0].evidence[0].quote).toBe(quote);
    for (const payload of [hit, neighbor, path]) {
      expect(JSON.stringify(payload)).not.toContain(stage);
      expect(JSON.stringify(payload)).not.toContain("editor-seven");
    }
  } finally {
    await g.close();
    await unlink(readersFile).catch(() => {});
  }
});
