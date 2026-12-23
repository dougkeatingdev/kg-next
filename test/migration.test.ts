import { releaseSchema, publishSchema } from "../src/contracts";
import { afterEach, expect, test } from "bun:test";
import type { Surreal } from "surrealdb";
import { openDatabase } from "../src/database";
import { claimPublisher, Publisher, head } from "../src/publication";
import { SearchIndexes, surfaces } from "../src/indexes";
import { Embeddings } from "../src/embeddings";
import { Migration } from "../src/migration";

let db: Surreal;
afterEach(async () => {
  await db?.close();
});
async function setup(widthOnly = false) {
  db = await openDatabase("migration", "mem://");
  const fence = await claimPublisher(db, "initial");
  const active = await SearchIndexes.open(db, 3, 1);
  const calls: string[] = [];
  const current = {
    model: "initial",
    dimensions: 3,
    allowedScopes: ["public"],
    inference: {
      extract: async () => [],
      embed: async (texts: string[]) => {
        calls.push(...texts);
        return texts.map(() => [1, 2, 3]);
      },
    },
  };
  const target = { ...current, indexDimensions: 2, model: widthOnly ? "initial" : "next" };
  const reopen = () => new Migration(db, fence, active, current, target);
  const publisher = new Publisher(db, "migration", "initial", fence, 0, active);
  await publisher.publish(
    releaseSchema.parse({
      operation: "release",
      base: 0,
      catalog: { mode: "fixed", predicates: [{ id: "employer", kind: "entity", cardinality: "one" }] },
    }),
  );
  async function add(base: number, entity: string, scope = "public") {
    const text = "Alice works at " + entity;
    await publisher.publish(
      publishSchema.parse({
        operation: "op" + base,
        base,
        scope,
        authority: 0,
        source: { id: "src" + base, revision: "1", family: "fixture", text },
        claims: [
          {
            subject: "Alice",
            predicate: "employer",
            value: { entity },
            start: 0,
            end: text.length,
            validFrom: "2026-01-01",
            validTo: "2027-01-01",
            action: base === 1 ? "assert" : "replace",
          },
        ],
      }),
    );
  }
  await add(1, "Atlas");
  return { calls, add, reopen, m: reopen(), active, fence, current, target };
}

test("shadow baseline, corrections, restart and exact historical coverage", async () => {
  const { m, reopen, calls, add } = await setup();
  expect((await m.status()).state).toBe("idle");
  const initial = await m.start();
  expect((await reopen().start()).generation).toBe(initial.generation);
  await add(2, "Birch");
  expect(calls).toEqual([]);
  expect(await m.step(1)).toMatchObject({ through: 3, pending: 1, ready: false });
  await expect(m.activate()).rejects.toThrow("coverage");
  expect((await reopen().step(1)).ready).toBe(true);
  await add(3, "Secret", "restricted");
  await expect(m.activate()).rejects.toThrow("caught up");
  expect(await reopen().step(1)).toMatchObject({ total: 3, eligible: 2, ready: true });
  expect(calls).toHaveLength(2);
  expect(calls.join("")).not.toContain("Secret");
  const table = surfaces("public", initial.generation);
  await db.query(`UPDATE ${table.history} SET vec=[0.0,1.0] WHERE kt=3`);
  await expect(m.activate()).rejects.toThrow("coverage");
  expect((await head(db)).model).toBe("initial");
  expect((await m.abort()).state).toBe("abandoned");
});

test("width-only shadow reuses full vectors and swaps without advancing K", async () => {
  const { m, active, current, calls } = await setup(true);
  await new Embeddings(db, current, active).drain();
  calls.length = 0;
  await m.start();
  expect((await m.step(1)).ready).toBe(true);
  const { indexes } = await m.activate();
  expect(indexes.width).toBe(2);
  expect(calls).toEqual([]);
  expect(await head(db)).toMatchObject({ k: 2, generation: indexes.generation, width: 2 });
  await expect(m.status()).rejects.toThrow("Stale");
});

test("configuration mismatch and publisher takeover fail closed", async () => {
  const { m, active, current, target, fence, calls } = await setup();
  await m.start();
  await expect(
    new Migration(db, fence, active, current, { ...target, model: "other" }).start(),
  ).rejects.toThrow("differs");
  await claimPublisher(db, current.model);
  await expect(m.step(1)).rejects.toThrow("Stale");
  expect(calls).toEqual([]);
});

test("publication between validation and commit yields a retryable conflict", async () => {
  const { m, add, fence, current, target, active } = await setup();
  await m.start();
  const racing = new Proxy(db, {
    get(object, key) {
      if (key === "query")
        return async (sql: string, bindings: Record<string, unknown>) => {
          if (sql.includes("UPSERT kg_migration:root"))
            await add((await head(db)).k, "Birch" + (await head(db)).k);
          return db.query(sql, bindings);
        };
      return Reflect.get(object, key);
    },
  });
  const concurrent = new Migration(racing, fence, active, current, target);
  await expect(concurrent.step(8)).rejects.toMatchObject({ status: 409 });
  expect((await m.step(8)).ready).toBe(true);
  await expect(concurrent.activate()).rejects.toMatchObject({ status: 409 });
  expect((await head(db)).model).toBe(current.model);
  expect((await m.step(8)).ready).toBe(true);
  await m.activate();
  expect((await head(db)).model).toBe(target.model);
});
