import { expect, test } from "bun:test";
import { Graph } from "../src/graph";
import { surfaces } from "../src/indexes";
import type { Inference } from "../src/types";

const at = "2026-05-15";
const visible = ["public"];
async function fixture(embed: Inference["embed"], run: (graph: Graph) => Promise<void>) {
  const g = await Graph.open({
    graph: "native_guards",
    endpoint: "mem://",
    model: "synthetic",
    dimensions: 4,
    indexDimensions: 2,
    allowedScopes: visible,
    inference: { embed, extract: async () => [] },
  });
  try {
    await g.release({
      operation: "schema",
      base: 0,
      catalog: { mode: "fixed", predicates: [{ id: "owner", kind: "entity", cardinality: "one" }] },
    });
    const claims = [
      ["X-42", "Atlas"],
      ["X-43", "Birch"],
    ].map(([subject, entity], i) => ({
      subject,
      predicate: "owner",
      value: { entity },
      validFrom: "2026-01-01",
      start: i * 6,
      end: i * 6 + 5,
    }));
    await g.publish({
      operation: "manual",
      base: 1,
      scope: "public",
      source: { id: "report", revision: "1", family: "registry", text: "Atlas Birch" },
      claims,
    });
    await g.embeddings.drain();
    await run(g);
  } finally {
    await g.close();
  }
}

test("zero cosine prefixes recover the exact full-dimensional result", async () => {
  await fixture(
    async (texts) => texts.map((t) => (t.includes("Atlas") ? [0, 0, 1, 0] : [1, 0, 0, 0])),
    async (g) => {
      const res = await g.query({ plan: "dual", query: "machine", at, semantic: "strict" }, visible);
      expect(res.retrieval).toMatchObject({ used: "exact", fallback: "zero-prefix" });
      expect(res.hits).toHaveLength(2);
      expect(res.approximate).toBe(false);
    },
  );
  let queries = 0;
  await fixture(
    async (texts) => texts.map((t) => (t === "machine" && ++queries ? [0, 0, 1, 0] : [1, 0, 0, 1])),
    async (g) => {
      const res = await g.query({ plan: "history", query: "machine", at, semantic: "strict" }, visible);
      expect(res.retrieval).toMatchObject({ used: "exact", fallback: "zero-query-prefix" });
      expect(queries).toBe(1);
      expect(res.hits).toHaveLength(2);
    },
  );
});

test("native lexical union and exact identifier protection survive unrelated terms and encoder outage", async () => {
  await fixture(
    async (texts) =>
      texts.map((t) => {
        if (t.includes("missing")) throw new Error("offline");
        return t.includes("Atlas") ? [1, 0, 1, 0] : [0, 1, 0, 1];
      }),
    async (g) => {
      const res = await g.query({ plan: "dual", query: "missing Atlas", at }, visible);
      expect(res.retrieval).toMatchObject({ used: "lexical", fallback: "encoder-unavailable" });
      expect(res.hits).toHaveLength(1);
      expect(res.hits[0]!.lexicalRank).toBe(1);
      expect(res.hits[0]!.segments[0]!.version.subject).toBe("X-42");
      const exact = await g.query({ plan: "dual", query: "X-42", at, candidates: 1, limit: 1 }, visible);
      expect(exact.hits[0]?.exact).toBe(true);
      expect(exact.hits[0]?.segments[0]!.version.subject).toBe("X-42");
      const total = await g.query({ plan: "dual", at, limit: 1 }, visible);
      expect(total.count).toBe(2);
      expect(total.retrieval.used).toBe("exact");
      expect(total.truncated).toBe(true);
      expect(total.approximate).toBe(false);
    },
  );
});

test("index outage falls back to the same eligibility slice", async () => {
  let calls = 0;
  await fixture(
    async (ts) =>
      ts.map((t) => {
        if (t === "machine") calls++;
        return [1, 1, 1, 1];
      }),
    async (g) => {
      await g.db.query(`REMOVE INDEX ranked ON ${surfaces("public").live}`);
      const result = await g.query(
        { plan: "dual", subject: "X-42", query: "machine", at, semantic: "strict" },
        visible,
      );
      expect(result.retrieval).toMatchObject({ used: "exact", fallback: "index-unavailable" });
      expect(calls).toBe(1);
      expect(result.hits).toHaveLength(1);
      expect(result.hits[0]!.segments[0]!.version.subject).toBe("X-42");
    },
  );
});
