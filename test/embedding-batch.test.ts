import { expect, test } from "bun:test";
import type { Surreal } from "surrealdb";
import { Embeddings } from "../src/embeddings";
import type { SearchIndexes } from "../src/indexes";
import type { Inference } from "../src/types";

const jobs = ["Atlas", "atlas", "Atlas", "Atlas"].map((rendering, i) => ({
  rendering,
  uid: String(i),
  kt: 10 + i,
  attempts: i,
  domain: i === 3 ? "restricted" : "public",
}));

function setup(embed: Inference["embed"]) {
  const retries: unknown[] = [];
  const writes: Parameters<SearchIndexes["complete"]>[0] = [];
  const db = {
    async query(_sql: string, bindings: { rid?: unknown }) {
      if (bindings.rid) retries.push(bindings);
      return [jobs];
    },
  } as unknown as Surreal;
  const indexes = {
    async complete(batch: typeof writes) {
      writes.push(...batch);
      return batch.length;
    },
  } as unknown as SearchIndexes;
  const worker = new Embeddings(
    db,
    {
      model: "synthetic",
      dimensions: 2,
      allowedScopes: ["public", "restricted"],
      inference: { embed, extract: async () => [] },
    },
    indexes,
  );
  return { worker, writes, retries };
}

test("only identical renderings in the same scope share inference, preserving job order", async () => {
  const calls: string[][] = [];
  const { worker, writes } = setup(async (texts) => {
    calls.push(texts);
    return texts.map((text) => (calls.length === 2 ? [-2, 0] : text === "Atlas" ? [2, 0] : [0, 4]));
  });
  expect(await worker.drain()).toBe(4);
  expect(calls).toEqual([["Atlas", "atlas"], ["Atlas"]]);
  const vectors = [
    [1, 0],
    [0, 1],
    [1, 0],
    [-1, 0],
  ];
  expect(writes).toEqual(jobs.map((job, i) => ({ ...job, vector: vectors[i]! })));
});

test("output sized for all jobs instead of unique inputs retries each affected job", async () => {
  const { worker, writes, retries } = setup(async (texts) =>
    texts.length === 1
      ? [[0, 2]]
      : [
          [1, 0],
          [0, 1],
          [1, 0],
        ],
  );
  expect(await worker.drain()).toBe(1);
  expect(writes).toEqual([{ ...jobs[3]!, vector: [0, 1] }]);
  expect(retries).toEqual(jobs.slice(0, 3).map((job) => expect.objectContaining(job)));
});
