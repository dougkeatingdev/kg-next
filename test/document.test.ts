import { expect, test } from "bun:test";
import { extractDocument } from "../src/document";
import type { Extraction, Inference } from "../src/types";

const options = { chunkSize: 256, overlap: 64 };
const quote = "Ali->Bea";
function mention(start = 0, overrides: Partial<Extraction> = {}): Extraction {
  return {
    subject: "Ali",
    predicate: "knows",
    value: { entity: "Bea" },
    negative: false,
    quote,
    start,
    end: start + quote.length,
    validFrom: null,
    validTo: null,
    ...overrides,
  };
}
const extract: Inference["extract"] = async (text) =>
  [...text.matchAll(/Ali->Bea/g)].map((match) => mention(match.index));

test("overlap joins duplicate extractions without merging distinct mentions or contradictory claims", async () => {
  const text = "x".repeat(210) + quote + "y".repeat(80) + quote;
  const result = await extractDocument(
    text,
    ["knows"],
    {
      extract: async (chunk, predicates) => {
        expect(predicates).toEqual(["knows"]);
        const found = await extract(chunk, predicates);
        return [...found, ...found, ...found.map((row) => ({ ...row, negative: true }))];
      },
    },
    options,
  );
  expect(result.chunks).toBe(2);
  expect(result.failures).toEqual([]);
  expect(result.proposals).toHaveLength(4);
  const positives = result.proposals.filter((p) => !p.negative);
  expect(positives.map((p) => [p.start, p.chunks])).toEqual([
    [210, [0, 1]],
    [298, [1]],
  ]);
  for (const p of result.proposals) expect(text.slice(p.start, p.end)).toBe(quote);
});

test("hard splits and overlap starts never bisect a surrogate pair", async () => {
  const emoji = "\u{1F4CC}";
  const text = "x".repeat(190) + emoji + "y".repeat(63) + emoji + quote;
  const seen: string[] = [];
  const result = await extractDocument(
    text,
    [],
    {
      extract: async (chunk, predicates) => {
        seen.push(chunk);
        return extract(chunk, predicates);
      },
    },
    options,
  );
  expect(seen).toEqual([text.slice(0, 255), text.slice(190)]);
  expect(result.proposals[0]).toMatchObject({ start: 257, end: 265, chunks: [1] });
  const contiguous: string[] = [];
  await extractDocument(
    text,
    [],
    {
      extract: async (chunk) => {
        contiguous.push(chunk);
        return [];
      },
    },
    { ...options, overlap: 0 },
  );
  expect(contiguous).toEqual([text.slice(0, 255), text.slice(255)]);
});

test("sentence boundaries preserve original whitespace and offsets", async () => {
  const prefix = "x".repeat(200) + ".";
  const text = prefix + "\r\n" + "z".repeat(40) + " " + "q".repeat(50) + quote;
  const chunks: string[] = [];
  const result = await extractDocument(
    text,
    [],
    {
      extract: async (chunk, predicates) => {
        chunks.push(chunk);
        return extract(chunk, predicates);
      },
    },
    { ...options, overlap: 0 },
  );
  expect(chunks).toEqual([prefix, text.slice(prefix.length)]);
  expect(result.proposals[0]?.start).toBe(text.indexOf(quote));
});

test("sequential extraction retains successes around a failed chunk and sanitizes errors", async () => {
  const text = quote + "x".repeat(504) + quote;
  let active = 0,
    peak = 0,
    calls = 0;
  const result = await extractDocument(
    text,
    [],
    {
      extract: async (chunk, predicates) => {
        const current = calls++;
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
        if (current === 1) throw new Error("sensitive provider exception");
        return extract(chunk, predicates);
      },
    },
    { ...options, overlap: 0 },
  );
  expect(peak).toBe(1);
  expect(result.proposals.map((p) => p.start)).toEqual([0, 512]);
  expect(result.failures).toEqual([{ chunk: 1, start: 256, end: 512, reason: "Chunk extraction failed" }]);
});

test("untrusted offsets, participant substitutions and invalid dates cannot be staged", async () => {
  const entries = [
    mention(),
    mention(1),
    mention(0, { end: 500 }),
    mention(0, { quote: "Ali->Eve" }),
    mention(0, { subject: "Eve" }),
    mention(0, { value: { entity: "Eve" } }),
    mention(0, { value: { scalar: "Eve" } }),
    mention(0, { validFrom: "2026-02-29" }),
    mention(0, { validFrom: "2026-06-01", validTo: "2026-06-01" }),
    { ...mention(), scope: "restricted" },
  ];
  const result = await extractDocument(quote, [], { extract: async () => entries }, options);
  expect(result.proposals).toEqual([{ ...mention(), chunks: [0] }]);
  expect(result.failures).toHaveLength(1);
  expect(result.failures[0]).toMatchObject({ chunk: 0, start: 0, end: quote.length });
});

test("validity defaults fill only missing bounds and never invent an interval", async () => {
  const rows = [
    mention(),
    mention(0, { validFrom: "2026-02-01" }),
    mention(0, { validTo: "2026-04-01" }),
    mention(0, { validFrom: "2028-01-01" }),
  ];
  const result = await extractDocument(
    quote,
    [],
    { extract: async () => rows },
    {
      ...options,
      validFrom: "2026-01-01",
      validTo: "2027-01-01",
    },
  );
  expect(result.proposals.map((p) => [p.validFrom, p.validTo])).toEqual([
    ["2026-01-01", "2027-01-01"],
    ["2026-02-01", "2027-01-01"],
    ["2026-01-01", "2026-04-01"],
  ]);
  expect(result.failures).toHaveLength(1);
});

test("invalid inputs and excess chunks are rejected before inference", async () => {
  let calls = 0;
  const provider = {
    extract: async () => {
      calls++;
      return [];
    },
  };
  for (const override of [
    { chunkSize: 255 },
    { chunkSize: 60001 },
    { overlap: -1 },
    { overlap: 86 },
    { overlap: 2.5 },
    { chunkSize: 50000, overlap: 4097 },
    { validFrom: "2026-02-30" },
    { validFrom: "2027-01-01", validTo: "2026-01-01" },
  ]) {
    await expect(extractDocument(quote, [], provider, { ...options, ...override })).rejects.toMatchObject({
      status: 400,
    });
  }
  await expect(extractDocument("x".repeat(250001), [], provider, options)).rejects.toThrow();
  const limit = "x".repeat(256 * 64);
  const settings = { ...options, overlap: 0 };
  await expect(extractDocument(limit + "x", [], provider, settings)).rejects.toMatchObject({ status: 413 });
  expect(calls).toBe(0);
  expect((await extractDocument(limit, [], provider, settings)).chunks).toBe(64);
  expect(calls).toBe(64);
});

test("proposal cap is on distinct grounded proposals and never silently truncates", async () => {
  const settings = { chunkSize: 60000, overlap: 0 };
  const provider = {
    extract: async (text: string) => {
      const observations = await extract(text, []);
      return [...observations, ...observations];
    },
  };
  expect((await extractDocument(quote.repeat(250), [], provider, settings)).proposals).toHaveLength(250);
  await expect(extractDocument(quote.repeat(251), [], provider, settings)).rejects.toMatchObject({
    status: 413,
  });
});
