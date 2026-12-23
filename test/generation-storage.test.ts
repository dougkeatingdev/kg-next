import { expect, test } from "bun:test";
import { openDatabase } from "../src/database";
import { Embeddings } from "../src/embeddings";
import { SearchIndexes, surfaces, searchRef } from "../src/indexes";
import { OPEN, type Version } from "../src/types";

const v: Version = {
  id: "one",
  subject: "a",
  predicate: "p",
  value: { scalar: "b" },
  negative: false,
  qualifiers: {},
  scope: "public",
  authority: 1,
  action: "assert",
  from: 0,
  to: OPEN,
  slot: "s",
  fact: "f",
  evidence: [],
  catalog: 1,
  text: "alpha",
  knownFrom: 1,
  knownTo: OPEN,
};

test("same-model generations isolate widths, retries, completed vectors and closures", async () => {
  const db = await openDatabase("generation_storage", "mem://");
  try {
    const legacy = await SearchIndexes.open(db, 3, 2);
    const shadow = await SearchIndexes.open(db, 3, 3, "new");
    const worker = (indexes: SearchIndexes, vector: number[]) =>
      new Embeddings(
        db,
        {
          model: "same",
          dimensions: 3,
          allowedScopes: ["public"],
          inference: { extract: async () => [], embed: async () => [vector] },
        },
        indexes,
      );
    for (const indexes of [legacy, shadow]) {
      await indexes.ensure(v.scope);
      await indexes.seed([v, { ...v, id: "two", action: "retract" }], "same");
    }
    expect(await worker(legacy, []).drain()).toBe(0);
    await legacy.seed([v], "same");
    expect(await worker(shadow, [1, 0, 0]).drain()).toBe(1);
    expect(
      await db.query("SELECT phase, attempts FROM $legacy; SELECT phase, attempts FROM $shadow;", {
        legacy: searchRef(v.id),
        shadow: searchRef(v.id, "new"),
      }),
    ).toEqual([[{ phase: "pending", attempts: 1 }], [{ phase: "ready", attempts: 0 }]]);
    expect(await db.query("SELECT VALUE uid FROM kg_search")).toEqual([["one", "one"]]);
    const resumed = await SearchIndexes.open(db, 3, 3, "new");
    expect(resumed.has(v.scope)).toBe(true);
    expect((await SearchIndexes.open(db, 3, 2)).has(v.scope)).toBe(true);
    const closed = { ...v, knownTo: 4 };
    await resumed.seed([closed], "same");
    await resumed.seed([closed], "same");
    const t = surfaces(v.scope, "new");
    expect(
      await db.query(
        `SELECT VALUE kt FROM ${t.text}; SELECT VALUE kt FROM ${t.history}; SELECT VALUE uid FROM ${t.live}; SELECT VALUE kt FROM ${surfaces(v.scope).text};`,
      ),
    ).toEqual([[4], [4], [], [OPEN]]);
    const segments = [{ version: closed, from: 0, to: OPEN, disputed: false }];
    const encode = async () => [1, 0, 0];
    expect((await worker(resumed, []).forQuery(segments, true, encode)).vectors.get(v.id)).toEqual([1, 0, 0]);
    expect((await worker(legacy, []).forQuery(segments, false, encode)).coverage).toBe("none");
  } finally {
    await db.close();
  }
});
