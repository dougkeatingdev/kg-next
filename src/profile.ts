import { z } from "zod";

type Value = string | number | boolean;
type Row = Record<string, Value | null>;
type Kind = "string" | "number" | "boolean";
type Field = {
  key: string;
  nonNull: number;
  nulls: number;
  missing: number;
  distinct: number;
  kinds: Record<Kind, number>;
  examples: Value[];
  multiValuedSubjects?: number;
  proposal?: { id: string; kind: Kind; cardinality: "one" | "set" };
  review?: string;
};
const unsafeKeys = new Set([...Object.getOwnPropertyNames(Object.prototype), "prototype"]);
function safeKey(key: string) {
  return (
    key.length > 0 &&
    key.length <= 128 &&
    key.trim() === key &&
    !unsafeKeys.has(key) &&
    !/[\u0000-\u001f\u007f]/u.test(key)
  );
}

// Preflight the original objects before Zod copies their keys. In particular,
// a JSON "__proto__" field must be rejected even if a parser would omit it.
function boundedRows(input: unknown): boolean {
  if (!Array.isArray(input) || !input.length || input.length > 1000) return false;
  const fields = new Set<string>();
  let cells = 0;
  let chars = 0;
  for (const row of input) {
    if (!row || typeof row !== "object") return false;
    const proto = Object.getPrototypeOf(row);
    if (proto !== null && proto !== Object.prototype) return false;
    for (const key of Reflect.ownKeys(row)) {
      if (typeof key !== "string" || !safeKey(key) || ++cells > 32_000 || fields.add(key).size > 64)
        return false;
      const descriptor = Object.getOwnPropertyDescriptor(row, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) return false;
      if (typeof descriptor.value === "string" && (chars += descriptor.value.length) > 1_000_000)
        return false;
    }
  }
  return fields.size > 0;
}

const cell = z.union([z.string().max(4096), z.number().finite(), z.boolean(), z.null()]);
export const profileSchema = z
  .strictObject({
    rows: z
      .custom<unknown[]>(boundedRows, "Expected 1–1000 bounded JSON rows with safe field names")
      .pipe(z.array(z.record(z.string(), cell)).min(1).max(1000)),
    subjectKey: z.string().refine(safeKey, "Invalid subject key").optional(),
  })
  .refine(({ rows, subjectKey }) => !subjectKey || rows.some((row) => Object.hasOwn(row, subjectKey)), {
    message: "Subject key is absent from every row",
    path: ["subjectKey"],
  });

function subjectCounts(rows: Row[], key: string) {
  const counts = new Map<Value, number>();
  let missingOrNull = 0;
  for (const row of rows) {
    const id = row[key];
    if (id == null) missingOrNull++;
    else counts.set(id, 1 + (counts.get(id) ?? 0));
  }
  const duplicateSubjects = [...counts.values()].filter((count) => count > 1).length;
  return {
    distinct: counts.size,
    duplicateSubjects,
    duplicateRows: rows.length - missingOrNull - counts.size,
    missingOrNull,
  };
}

function overlaps(columns: Map<string, Set<Value>>) {
  const joins = [];
  const entries = [...columns];
  for (const [i, [left, a]] of entries.entries()) {
    for (const [right, b] of entries.slice(i + 1)) {
      const [small, large] = a.size <= b.size ? [a, b] : [b, a];
      let sharedDistinct = 0;
      for (const value of small) if (large.has(value)) sharedDistinct++;
      if (sharedDistinct < 3 || sharedDistinct * 2 < small.size) continue;
      joins.push({
        hypothesis: true,
        left,
        right,
        sharedDistinct,
        leftCoverage: sharedDistinct / a.size,
        rightCoverage: sharedDistinct / b.size,
      });
    }
  }
  joins.sort((a, b) => b.sharedDistinct - a.sharedDistinct);
  return { joins: joins.slice(0, 20), joinsTruncated: joins.length > 20 };
}

export function profile(input: unknown) {
  const { rows, subjectKey } = profileSchema.parse(input);
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))].sort();
  const subjects = subjectKey ? subjectCounts(rows, subjectKey) : undefined;
  const ids = subjectKey ? rows.map((row) => row[subjectKey]) : [];
  const ambiguous = ids.some(
    (id) => typeof id !== typeof ids[0] || typeof id === "boolean" || (typeof id === "string" && !id.trim()),
  );
  const columns = new Map<string, Set<Value>>();
  const fields = keys.map((key): Field => {
    const kinds = { string: 0, number: 0, boolean: 0 };
    const values = new Set<Value>();
    const first = new Map<Value, Value>();
    const multiple = new Set<Value>();
    let missing = 0;
    let nulls = 0;
    for (const row of rows) {
      const value = row[key];
      if (value === undefined) {
        missing++;
        continue;
      }
      if (value === null) {
        nulls++;
        continue;
      }
      kinds[typeof value as keyof typeof kinds]++;
      values.add(value);
      const id = subjectKey && row[subjectKey];
      if (id == null) continue;
      if (!first.has(id)) first.set(id, value);
      else if (first.get(id) !== value) multiple.add(id);
    }
    const observed = (Object.keys(kinds) as (keyof typeof kinds)[]).filter((k) => kinds[k]);
    const kind = observed[0];
    const nonNull = rows.length - missing - nulls;
    if (observed.length === 1 && kind !== "boolean" && values.size >= 3) columns.set(key, values);
    const summary = {
      key,
      nonNull,
      nulls,
      missing,
      distinct: values.size,
      kinds,
      examples: [...values].slice(0, 3),
      multiValuedSubjects: subjectKey ? multiple.size : undefined,
    };
    if (key === subjectKey) return { ...summary, review: "Subject identifier" };
    if (!kind) return { ...summary, review: "No non-null values" };
    if (observed.length > 1) return { ...summary, review: "Mixed scalar kinds" };
    if (!subjects || subjects.missingOrNull) return { ...summary, review: "Need a complete subject key" };
    if (ambiguous) return { ...summary, review: "Ambiguous subject identifiers" };
    if (first.size < 2) return { ...summary, review: "Fewer than two observed subjects" };
    // A sample is evidence for review only. Absence of nulls does not imply
    // requiredness, and overlapping values do not establish an entity link.
    return { ...summary, proposal: { id: key, kind, cardinality: multiple.size ? "set" : "one" } };
  });
  return { rows: rows.length, subjectKey, subjects, fields, ...overlaps(columns) };
}
