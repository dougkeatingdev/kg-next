import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChunkCache } from "../scripts/preprocessing/cache";
import { digest } from "../src/contracts";
import type { Extraction } from "../src/types";

const key = digest("first");
const quote = "Ali knows Bea";
const text = quote + " and other details";
const row: Extraction = {
  subject: "Ali",
  predicate: "knows",
  value: { entity: "Bea" },
  negative: false,
  validFrom: null,
  validTo: null,
  quote,
  start: 0,
  end: quote.length,
};

let directory: string;
let cache: ChunkCache;
let file: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "kg-chunk-"));
  cache = new ChunkCache(directory);
  file = join(directory, key + ".json");
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

test("successful extractions and empty results survive reopening and replacement", async () => {
  expect(await cache.get(key, text)).toBeUndefined();
  await cache.put(key, text, [row]);
  expect(await new ChunkCache(directory).get(key, text)).toEqual([row]);
  expect(await readFile(file, "utf8")).not.toContain("other details");
  expect(await cache.get(key, "different text")).toBeUndefined();
  await cache.put(key, text, []);
  expect(await new ChunkCache(directory).get(key, text)).toEqual([]);
  expect(await readdir(directory)).toEqual([key + ".json"]);
});

test("truncated, modified and misplaced checkpoints are misses", async () => {
  await cache.put(key, text, [row]);
  const other = digest("other");
  await copyFile(file, join(directory, other + ".json"));
  expect(await cache.get(other, text)).toBeUndefined();
  const data = JSON.parse(await readFile(file, "utf8"));
  data.rows = [];
  await writeFile(file, JSON.stringify(data));
  expect(await cache.get(key, text)).toBeUndefined();
  await writeFile(file, "{");
  expect(await cache.get(key, text)).toBeUndefined();
});

test("invalid or saturated rows are rejected even with a matching checksum", async () => {
  const invalid = [
    [{ ...row, start: 1 }],
    [{ ...row, subject: "Zoe" }],
    [{ ...row, predicate: "" }],
    Array<Extraction>(100).fill(row),
  ];
  for (const rows of invalid) {
    await cache.put(key, text, []);
    await expect(cache.put(key, text, rows)).rejects.toThrow("Invalid chunk cache rows");
    expect(await cache.get(key, text)).toEqual([]);
    await writeFile(file, JSON.stringify({ rows, checksum: digest([key, rows]) }));
    expect(await cache.get(key, text)).toBeUndefined();
  }
});

test("both operations reject unsafe and noncanonical keys", async () => {
  for (const bad of ["../" + key, key.toUpperCase(), key.slice(1), "g".repeat(64)]) {
    await expect(cache.get(bad, text)).rejects.toThrow("Invalid chunk cache key");
    await expect(cache.put(bad, text, [])).rejects.toThrow("Invalid chunk cache key");
  }
  expect(await readdir(directory)).toEqual([]);
});

test("failed replacement cleans up its temporary file", async () => {
  await mkdir(file);
  await expect(cache.put(key, text, [row])).rejects.toThrow("Chunk cache write failed");
  expect(await readdir(directory)).toEqual([key + ".json"]);
});
