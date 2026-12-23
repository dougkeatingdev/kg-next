import { expect, test } from "bun:test";
import { profile, profileSchema } from "../src/profile";

test("counts duplicate keys separately from distinct values per subject", () => {
  const input = {
    subjectKey: "id",
    rows: [
      { id: 0, tag: "green", flag: false, any: 1 },
      { id: 0, tag: "green", flag: false, any: "1" },
      { id: 0, tag: "blue", flag: false, any: true },
      { id: 1, tag: "red", flag: true, any: null },
      { id: 1, tag: "red", flag: true },
    ],
  };
  const result = profile(input);
  expect(profile(input)).toEqual(result);
  expect(result.subjects).toEqual({ distinct: 2, duplicateSubjects: 2, duplicateRows: 3, missingOrNull: 0 });
  const [any, flag, id, tag] = result.fields;
  expect(any).toMatchObject({
    key: "any",
    nonNull: 3,
    nulls: 1,
    missing: 1,
    distinct: 3,
    kinds: { boolean: 1, number: 1, string: 1 },
    examples: [1, "1", true],
    multiValuedSubjects: 1,
    review: "Mixed scalar kinds",
  });
  expect(flag).toMatchObject({
    multiValuedSubjects: 0,
    proposal: { id: "flag", kind: "boolean", cardinality: "one" },
  });
  expect(id).not.toHaveProperty("proposal");
  expect(tag).toMatchObject({
    multiValuedSubjects: 1,
    proposal: { id: "tag", kind: "string", cardinality: "set" },
  });
  expect(tag!.proposal).not.toHaveProperty("required");
});

test("missing subjects cannot establish cardinality and are not grouped", () => {
  const rows = [{ id: null, color: "red", empty: null }, { color: "blue" }, { id: 1, color: "yellow" }];
  const result = profile({ rows, subjectKey: "id" });
  expect(result.subjects?.missingOrNull).toBe(2);
  expect(result.fields[0]).toMatchObject({
    key: "color",
    multiValuedSubjects: 0,
    review: "Need a complete subject key",
  });
  expect(result.fields[1]).toMatchObject({ key: "empty", review: "No non-null values", missing: 2 });
  expect(profile({ rows }).fields.every((f) => f.review && !f.proposal)).toBe(true);
  const mixed = profile({
    subjectKey: "id",
    rows: [
      { id: "1", color: "red" },
      { id: 1, color: "blue" },
    ],
  });
  expect(mixed.fields[0]!.review).toBe("Ambiguous subject identifiers");
});

test("typed overlap is a hypothesis only, excludes low cardinality and mixed columns", () => {
  const rows = [1, 2, 3, 4].map((id) => ({
    id,
    ref: id === 4 ? 1 : id,
    text: String(id),
    mixed: id === 4 ? "4" : id,
    bool: id > 1,
    constant: "x",
  }));
  const result = profile({ rows, subjectKey: "id" });
  expect(result.joins).toEqual([
    {
      hypothesis: true,
      left: "id",
      right: "ref",
      sharedDistinct: 3,
      leftCoverage: 0.75,
      rightCoverage: 1,
    },
  ]);
  expect(result.fields.find((field) => field.key === "ref")!.proposal!.kind).toBe("number");
  expect(result.joinsTruncated).toBe(false);
  const many = profile({
    rows: [1, 2, 3].map((i) => Object.fromEntries(Array.from("abcdefgh", (key) => [key, i]))),
  });
  expect(many.joinsTruncated).toBe(true);
  expect(many.joins).toHaveLength(20);
});

test("strict JSON shape, key safety and bounded work", () => {
  const valid = [{ x: 1 }];
  const wide = Object.fromEntries(Array.from({ length: 65 }, (_, n) => ["k" + n, n]));
  const invalid = [
    { rows: valid, extra: true },
    { rows: valid, subjectKey: "unknown" },
    { rows: [] },
    { rows: [{}] },
    { rows: Array(1001).fill(valid[0]) },
    { rows: [wide] },
    { rows: Array.from({ length: 65 }, (_, n) => ({ ["k" + n]: 1 })) },
    { rows: Array(1000).fill({ v: "x".repeat(1001) }) },
    ...[NaN, Infinity, -Infinity, undefined, {}, [], "x".repeat(4097)].map((x) => ({ rows: [{ x }] })),
    ...["__proto__", "prototype", "constructor", "toString", "", " ", "a\n", "k".repeat(129)].map((key) => ({
      rows: [{ [key]: "bad", x: 1 }],
    })),
    { rows: [Object.create({ bad: 1 })] },
  ];
  for (const value of invalid) expect(profileSchema.safeParse(value).success).toBe(false);
  expect(profile({ rows: Array(1000).fill(valid[0]) }).rows).toBe(1000);
});
