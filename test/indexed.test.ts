import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { Graph } from "../src/graph";
import { SearchIndexes, surfaces } from "../src/indexes";
import type { Inference } from "../src/types";

const visible = ["public"];
const all = [...visible, "restricted"];
const at = "2026-05-01";
const year = { from: "2026-01-01", to: "2027-01-01" };
const plans = ["dual", "history"] as const;
const strict = { query: "machine", semantic: "strict", at };
const config = {
  graph: "indexed",
  endpoint: "mem://",
  model: "synthetic",
  dimensions: 4,
  indexDimensions: 2,
  allowedScopes: all,
};
// Atlas and the query share a full vector. Birch has a similar prefix but
// the opposite tail. Ranking the prefix alone would prefer Birch over Cedar.
const vectors: Inference["embed"] = async (texts) =>
  texts.map((text) =>
    text.includes("Birch") ? [1, 0.1, -3, 1] : text.includes("Cedar") ? [0.2, 1, 2, 1] : [1, 0, 3, 1],
  );

let db: Graph | undefined;
afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function setup(embed: Inference["embed"] | null = vectors, endpoint = config.endpoint) {
  db = await Graph.open({
    ...config,
    endpoint,
    inference: embed ? { embed, extract: async () => [] } : undefined,
  });
  await db.release({
    operation: "release",
    base: 0,
    catalog: {
      mode: "fixed",
      predicates: [{ id: "employer", kind: "entity", cardinality: "one" }],
    },
  });
  return db;
}

function report(
  base: number,
  entity: string,
  options: {
    scope?: string;
    authority?: number;
    subject?: string;
    from?: string;
    to?: string;
    replace?: boolean;
  } = {},
) {
  const { subject = "Alice", scope = "public", authority = 0 } = options;
  const text = [subject, "works at", entity].join(" ");
  return {
    base,
    operation: "op" + base,
    scope,
    authority,
    source: { id: "src" + base, revision: "1", family: "fixture", text },
    claims: [
      {
        subject,
        predicate: "employer",
        value: { entity },
        start: 0,
        end: text.length,
        validFrom: options.from ?? year.from,
        validTo: options.to ?? year.to,
        action: options.replace ? "replace" : "assert",
      },
    ],
  };
}

function values(result: Awaited<ReturnType<Graph["query"]>>) {
  return result.hits.map((hit) => hit.segments[0]!.version.value);
}

test("an interrupted multi-page backfill resumes without duplicate vectors and pins its width", async () => {
  const g = await setup();
  const payload = report(1, "Atlas");
  const claims = Array.from({ length: 131 }, (_, i) => ({ ...payload.claims[0]!, subject: "Person" + i }));
  await g.publish({ ...payload, claims });
  expect(await g.embeddings.drain(64)).toBe(64);
  const { text, live, history } = surfaces("public");
  await g.db.query(`UPDATE kg_surface SET complete=false; DELETE ${text}; DELETE ${history};`);
  const restored = await SearchIndexes.open(g.db, 4, 2);
  expect(restored.has("public")).toBe(true);
  const [lex, now, old] = await g.db.query<[string[], string[], string[]]>(
    `SELECT VALUE uid FROM ${text}; SELECT VALUE uid FROM ${live}; SELECT VALUE uid FROM ${history};`,
  );
  expect(new Set(lex).size).toBe(131);
  expect(now).toHaveLength(64);
  expect(old.sort()).toEqual(now.sort());
  await expect(SearchIndexes.open(g.db, 4, 3)).rejects.toThrow("Index width differs");
});

test("domain visibility and slot resolution precede full-vector voting in both indexes", async () => {
  const g = await setup();
  await g.publish(report(1, "Atlas"));
  await g.publish(report(2, "Cedar", { subject: "Ben" }));
  await g.publish(report(3, "Birch", { scope: "restricted", authority: 1 }));
  await g.embeddings.drain();
  for (const plan of plans) {
    const request = { ...strict, plan };
    const basic = await g.query(request, visible);
    expect(basic.retrieval).toMatchObject({ requested: plan, used: plan === "dual" ? "hnsw" : "diskann" });
    expect(values(basic)).toEqual([{ entity: "Atlas" }, { entity: "Cedar" }]);
    expect(basic.disputes).toEqual([]);
    const full = await g.query(request, all);
    expect(full.retrieval.used).toBe(basic.retrieval.used);
    expect(full.retrieval.prefixDimensions).toBe(2);
    expect(values(full)).toEqual([{ entity: "Cedar" }, { entity: "Birch" }]);
    expect(full.hits.map((hit) => hit.denseRank)).toEqual([1, 2]);
    const old = await g.query({ ...request, k: 3 }, all);
    expect(old.retrieval.used).toBe("diskann");
    expect(values(old)).toEqual(values(basic));
    const lexical = await g.query({ at, plan, query: "Atlas", semantic: "off" }, all);
    expect(lexical.hits).toEqual([]);
  }
});

test("split evidence earns one vote and throughout uses all contiguous fragments", async () => {
  const g = await setup();
  const mid = "2026-07-01";
  await g.publish(report(1, "Atlas", { to: mid }));
  await g.publish(report(2, "Atlas", { from: mid }));
  await g.publish(report(3, "Birch", { subject: "Ben", from: mid }));
  await g.embeddings.drain();
  for (const plan of plans) {
    const request = { ...year, plan, query: "machine", semantic: "strict" };
    const result = await g.query(request, visible);
    expect(result.retrieval.used).toBe(plan === "dual" ? "hnsw" : "diskann");
    expect(result.hits.map((hit) => hit.denseRank)).toEqual([1, 2]);
    expect(result.hits[0]!.score).toBeCloseTo(1 / 61, 10);
    const covered = await g.query({ ...request, throughout: true }, visible);
    expect(covered.retrieval.used).toBe(result.retrieval.used);
    expect(values(covered)).toEqual([{ entity: "Atlas" }]);
    expect(covered.hits[0]!.segments.map(({ from, to }) => [from, to])).toEqual([
      [Date.parse(year.from), Date.parse(mid)],
      [Date.parse(mid), Date.parse(year.to)],
    ]);
  }
});

test("without an encoder both plans preserve lexical recall and reject strict mode", async () => {
  const g = await setup(null);
  await g.publish(report(1, "Atlas"));
  for (const plan of plans) {
    const request = { plan, at, query: "Alice Atlas" };
    const result = await g.query(request, visible);
    expect(result.retrieval.used).toBe("lexical");
    expect(result.semanticUsed).toBe(false);
    expect(result.hits[0]!.lexicalRank).toBe(1);
    await expect(g.query({ ...request, semantic: "strict" }, visible)).rejects.toThrow();
  }
});

test("a restricted rival affects strict coverage and dispute proofs only when authorized", async () => {
  const g = await setup();
  await g.publish(report(1, "Atlas"));
  await g.embeddings.drain();
  await g.publish(report(2, "Birch", { scope: "restricted" }));
  for (const plan of plans) {
    const request = { ...strict, plan, query: "Atlas", limit: 1 };
    const basic = await g.query(request, visible);
    expect(basic.coverage).toBe("complete");
    expect(basic.disputes).toEqual([]);
    await expect(g.query(request, all)).rejects.toThrow("coverage incomplete");
    const partial = await g.query({ ...request, semantic: "auto" }, all);
    expect(partial.retrieval.used).toBe(plan === "dual" ? "hnsw" : "diskann");
    expect(partial.coverage).toBe("partial");
    expect(partial.hits).toHaveLength(1);
    expect(partial.disputes.map((s) => s.version.value)).toEqual(
      expect.arrayContaining([{ entity: "Atlas" }, { entity: "Birch" }]),
    );
  }
});

test("a late worker cannot restore a closed current vector, retry restores its history", async () => {
  let corrected = false;
  const g = await setup(async (texts) => {
    if (!corrected) {
      await db!.publish(report(2, "Birch", { replace: true }));
      corrected = true;
    }
    return vectors(texts);
  });
  await g.publish(report(1, "Atlas"));
  expect(await g.embeddings.drain()).toBe(0);
  expect(corrected).toBe(true);
  for (const plan of plans) {
    const lagged = await g.query({ at, query: "Alice Birch", plan }, visible);
    expect(lagged.retrieval.used).toBe("lexical");
    expect(values(lagged)).toEqual([{ entity: "Birch" }]);
    await expect(g.query({ ...strict, plan, k: 2 }, visible)).rejects.toThrow("coverage incomplete");
  }
  expect(await g.embeddings.drain()).toBe(2);
  for (const plan of plans) {
    expect(values(await g.query({ ...strict, plan }, visible))).toEqual([{ entity: "Birch" }]);
    expect(values(await g.query({ ...strict, plan, k: 2 }, visible))).toEqual([{ entity: "Atlas" }]);
  }
});

for (const plan of plans) {
  test(plan + " retains the captured knowledge revision through a correction during encoding", async () => {
    let corrected = false;
    const g = await setup(async (texts) => {
      if (!corrected && texts[0] === strict.query) {
        await db!.publish(report(2, "Birch", { replace: true }));
        corrected = true;
      }
      return vectors(texts);
    });
    await g.publish(report(1, "Atlas"));
    await g.embeddings.drain();
    const result = await g.query({ ...strict, plan }, visible);
    expect(corrected).toBe(true);
    expect(result.k).toBe(2);
    expect(result.retrieval.used).toBe("diskann");
    expect(values(result)).toEqual([{ entity: "Atlas" }]);
    await g.embeddings.drain();
    expect(values(await g.query({ ...strict, plan }, visible))).toEqual([{ entity: "Birch" }]);
  });
}

for (const legacy of [false, true]) {
  test(
    legacy
      ? "migrate closed, open and queued jobs without re-encoding ready vectors"
      : "reopening SurrealKV preserves both indexes and historical routing",
    async () => {
      const root = await mkdtemp("test/indexed-");
      const endpoint = "surrealkv://" + root + "/data";
      try {
        const g = await setup(vectors, endpoint);
        await g.publish(report(1, "Atlas"));
        await g.embeddings.drain();
        await g.publish(report(2, "Birch", { replace: true }));
        await g.embeddings.drain();
        if (legacy) {
          await g.publish(report(3, "Cedar", { subject: "Ben" }));
          // Simulate a pre-index store using only the disposable fixture.
          for (const table of Object.values(surfaces("public"))) {
            await g.db.query(`REMOVE TABLE ${table}`);
          }
          await g.db.query("DELETE kg_surface");
        }
        await g.close();
        db = undefined;
        const encoded: string[] = [];
        db = await Graph.open({
          ...config,
          endpoint,
          inference: {
            embed: async (texts) => {
              encoded.push(...texts);
              return vectors(texts);
            },
            extract: async () => [],
          },
        });
        if (legacy) {
          const tables = surfaces("public");
          const [lex, live, history] = await db.db.query<
            [{ state: string }[], { kf: number }[], { kf: number }[]]
          >(
            `SELECT state, kf FROM ${tables.text} ORDER BY kf;
         SELECT kf FROM ${tables.live};
         SELECT kf FROM ${tables.history} ORDER BY kf;`,
          );
          expect(lex.map((row) => row.state)).toEqual(["ready", "ready", "pending"]);
          expect(live.map((row) => row.kf)).toEqual([3]);
          expect(history.map((row) => row.kf)).toEqual([2, 3]);
          const queued = await db.query({ at, query: "Ben Cedar", plan: "dual", semantic: "off" }, visible);
          expect(values(queued)).toEqual([{ entity: "Cedar" }]);
        }
        expect(await db.embeddings.drain()).toBe(legacy ? 1 : 0);
        expect(encoded).toHaveLength(legacy ? 1 : 0);
        if (legacy) expect(encoded[0]).toContain("Cedar");
        for (const plan of plans) {
          const now = await db.query({ ...strict, plan }, visible);
          expect(now.retrieval.used).toBe(plan === "dual" ? "hnsw" : "diskann");
          expect(values(now)).toEqual(
            legacy ? [{ entity: "Cedar" }, { entity: "Birch" }] : [{ entity: "Birch" }],
          );
          const old = await db.query({ ...strict, plan, k: 2 }, visible);
          expect(old.retrieval.used).toBe("diskann");
          expect(values(old)).toEqual([{ entity: "Atlas" }]);
        }
      } finally {
        await db?.close();
        db = undefined;
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
      }
    },
  );
}
