import { expect, test } from "bun:test";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { Graph } from "../src/graph";
import { subjectTag } from "../src/removal";
import { surfaces } from "../src/indexes";

test("removing the object of a relationship also protects a restored backup and queued work", async () => {
  const root = "test/temporary-" + crypto.randomUUID();
  await mkdir(root);
  const file = root + "/removals.json";
  const config = {
    graph: "privacy",
    model: "test",
    dimensions: 2,
    allowedScopes: ["public"],
    inference: { extract: async () => [], embed: async (texts: string[]) => texts.map(() => [1, 0]) },
  };
  const open = (name: string, removalsFile?: string) =>
    Graph.open({ ...config, endpoint: "surrealkv://" + root + "/" + name, removalsFile });
  const text = "Alice manages Bob. Bob manages Carol.";
  const source = { id: "org", family: "org", revision: "1", text };
  const claim = {
    subject: "Alice",
    predicate: "manages",
    value: { entity: "Bob" },
    validFrom: "2026-01-01",
    start: 0,
    end: 18,
  };
  const command = {
    operation: "one",
    base: 1,
    scope: "public",
    source,
    claims: [claim, { ...claim, subject: "Bob", value: { entity: "Carol" }, start: 19, end: text.length }],
  };
  const query = { at: "2026-03-01", k: 2 };
  let g: Graph | undefined;
  try {
    g = await open("active");
    await g.release({
      operation: "schema",
      base: 0,
      catalog: { mode: "fixed", predicates: [{ id: "manages", kind: "entity", cardinality: "set" }] },
    });
    await g.publish(command);
    expect((await g.query(query, ["public"])).count).toBe(2);
    expect(await g.embeddings.drain(1)).toBe(1);
    // Simulate a commit whose post-commit receipt never made it to disk.
    await g.db.query("DELETE kg_confirmed:2");
    await g.close();
    g = undefined;
    await cp(root + "/active", root + "/backup", { recursive: true });
    await writeFile(
      file,
      JSON.stringify({ format: "kg-removal-v1", graph: "privacy", tags: [subjectTag("Bob")] }),
    );
    for (const [name, manifest] of [
      ["active", file],
      ["backup", file],
      ["backup", undefined],
    ] as const) {
      g = await open(name, manifest);
      const [receipts] = await g.db.query<[unknown[]]>("SELECT * FROM kg_confirmed:2");
      expect(receipts).toHaveLength(1);
      expect(await g.embeddings.drain()).toBe(0);
      expect(await g.query(query, ["public"])).toMatchObject({ historicalGap: true, count: 0, hits: [] });
      expect((await g.query(query, ["other"])).historicalGap).toBe(false);
      await expect(g.publish(command)).rejects.toThrow("removed");
      await expect(
        g.publish({ ...command, base: 2, operation: "retry", source: { ...source, id: "fresh" } }),
      ).rejects.toThrow("removal");
      for (const table of [
        "kg_assertion",
        "kg_search",
        "kg_arc",
        "kg_source",
        "kg_observation",
        ...Object.values(surfaces("public")),
      ]) {
        const [rows] = await g.db.query<[unknown[]]>("SELECT * FROM " + table);
        expect(rows).toHaveLength(0);
      }
      await g.close();
      g = undefined;
    }
  } finally {
    await g?.close();
    const path = resolve(root);
    if (dirname(path) === resolve("test")) await rm(path, { recursive: true, force: true, maxRetries: 3 });
  }
});
