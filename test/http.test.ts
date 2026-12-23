import { test, expect } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { Graph } from "../src/graph";
import { api } from "../src/http";
import { claimPublisher } from "../src/publication";

test("access is scoped at retrieval and disclosure, snapshots cannot cross grants", async () => {
  const reader = randomUUID(),
    admin = randomUUID(),
    another = randomUUID();
  const readersFile = "test/.grants-" + randomUUID() + ".json";
  const configure = async (scopes: string[], epoch = 1) => {
    await Bun.write(
      readersFile,
      JSON.stringify(
        [reader, another].map((token) => ({
          tokenHash: createHash("sha256").update(token).digest("hex"),
          scopes,
          epoch,
        })),
      ),
    );
  };
  let revoke = false;
  const g = await Graph.open({
    graph: "http_test",
    endpoint: "mem://",
    model: "fake",
    dimensions: 2,
    allowedScopes: ["public", "restricted"],
    inference: {
      extract: async () => [],
      async embed(texts) {
        if (revoke) await configure(["public"], 3);
        return texts.map(() => [0, 1]);
      },
    },
  });
  const handle = api(g, { admin, readersFile });
  const post = (token: string, route: string, body: unknown) =>
    handle(
      new Request("http://localhost/v1/" + route, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
          "X-KG-Scopes": "public,restricted",
        },
        body: JSON.stringify(body),
      }),
    );
  const may = { subject: "M", at: "2026-05-15" };
  const send = async (token: string, body: unknown) => {
    const result = await post(token, "query", body);
    expect(result.status).toBe(200);
    return (await result.json()) as any;
  };
  try {
    await configure(["public"]);
    expect((await post(reader, "publish", {})).status).toBe(403);
    expect((await post(randomUUID(), "query", {})).status).toBe(401);
    expect((await post(reader, "query", { ...may, k: 0 })).status).toBe(403);
    expect(
      (
        await post(admin, "catalog", {
          operation: "cat",
          base: 0,
          catalog: { mode: "fixed", predicates: [{ id: "owner", kind: "entity", cardinality: "one" }] },
        })
      ).status,
    ).toBe(200);
    const publish = async (base: number, scope: string, entity: string) => {
      const res = await post(admin, "publish", {
        operation: "claim" + base,
        base,
        scope,
        authority: base,
        source: { id: "x", revision: String(base), family: "test", text: entity },
        claims: [
          {
            subject: "M",
            predicate: "owner",
            value: { entity },
            start: 0,
            end: entity.length,
            validFrom: "2026-01-01",
          },
        ],
      });
      expect(res.status).toBe(200);
    };
    await publish(1, "public", "Atlas");
    const initial = await send(reader, may);
    expect(initial.k).toBeUndefined();
    expect(initial.catalog).toBeUndefined();
    expect(initial.retrieval).toBeUndefined();
    expect(initial.hits[0].segments[0].value.entity).toBe("Atlas");
    await publish(2, "restricted", "Secret");
    const later = await send(reader, may);
    expect(later.hits).toEqual(initial.hits);
    expect(JSON.stringify(later)).not.toContain("Secret");
    expect((await send(admin, may)).hits[0].segments[0].value.entity).toBe("Secret");
    await publish(3, "public", "Birch");
    expect((await send(reader, may)).hits[0].segments[0].value.entity).toBe("Birch");
    const old = await send(reader, { ...may, snapshot: initial.snapshot });
    expect(old.hits).toEqual(initial.hits);
    expect(JSON.stringify(old)).not.toContain("knownTo");
    expect((await post(another, "query", { ...may, snapshot: initial.snapshot })).status).toBe(400);
    await configure(["public", "restricted"], 2);
    expect((await post(reader, "query", { ...may, snapshot: initial.snapshot })).status).toBe(400);
    await publish(4, "restricted", "Restricted");
    expect(await g.embeddings.drain()).toBe(4);
    revoke = true;
    const response = await post(reader, "query", {
      ...may,
      query: "machine",
      semantic: "strict",
      plan: "dual",
    });
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain("Restricted");
  } finally {
    await g.close();
    await unlink(readersFile).catch(() => {});
  }
});

test("a new publisher fences old writers and cannot silently mix model generations", async () => {
  const g = await Graph.open({
    graph: "fence",
    endpoint: "mem://",
    model: "first",
    dimensions: 2,
    allowedScopes: [],
  });
  try {
    await expect(claimPublisher(g.db, "second")).rejects.toThrow(/configuration differs/);
    expect(await claimPublisher(g.db, "first")).toBe(2);
    await expect(
      g.release({ base: 0, operation: "late", catalog: { mode: "fixed", predicates: [] } }),
    ).rejects.toThrow(/Stale/);
  } finally {
    await g.close();
  }
});
