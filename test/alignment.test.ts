import { expect, test } from "bun:test";
import { createAligner, semanticSuggestions, suggest, type Term } from "../src/alignment";
import { catalogSchema } from "../src/contracts";

const options = { apiKey: "offline-only", chatModel: "fixture/model", timeoutMs: 3000 };
const term: Term = { predicate: "works_for", kind: "entity", examples: ["Alice joined a company"] };
const employer = { id: "employer", kind: "entity", aliases: ["worksFor"], cardinality: "one" };
const catalog = catalogSchema.parse({
  mode: "fixed",
  predicates: [employer, { ...employer, id: "affiliation", aliases: [], description: "company joined" }],
});

test("normalized aliases, near misses and description tokens contribute to suggestions", () => {
  const result = suggest(term, catalog);
  expect(result[0]).toMatchObject({ id: "employer", compatible: true, score: 1 });
  expect(result[1]?.id).toBe("affiliation");
  expect(suggest({ ...term, predicate: "employr" }, catalog)[0]?.id).toBe("employer");
  expect(suggest({ ...term, predicate: " ＷＯＲＫＳ-FOR " }, catalog)[0]?.score).toBe(1);
  expect(suggest({ ...term, predicate: "!!!" }, catalog)).toEqual([]);
});

test("units are case sensitive and missing units do not match", () => {
  const typed = catalogSchema.parse({
    mode: "seeded",
    predicates: [
      { ...employer, id: "a", kind: "number", unit: "m" },
      { ...employer, id: "b", kind: "number", unit: "M" },
      { ...employer, id: "c", kind: "number" },
      { ...employer, id: "d", kind: "string", unit: "m" },
    ],
  });
  const result = suggest({ ...term, kind: "number", unit: "m" }, typed);
  expect(result.map((x) => [x.id, x.compatible])).toEqual([
    ["a", true],
    ["b", false],
    ["c", false],
    ["d", false],
  ]);
  expect(result[1]?.reason).toContain("unit mismatch");
  expect(result[3]?.reason).toContain("kind mismatch");
});

function mock(answer: unknown, inspect?: (body: string) => void) {
  const request = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const body = await req.text();
      inspect?.(body);
      if (answer instanceof Response) return answer;
      const message = { role: "assistant", content: JSON.stringify(answer) };
      const choice = { index: 0, finish_reason: "stop" };
      if (JSON.parse(body).stream) {
        const chunk = { choices: [{ ...choice, delta: message }] };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return Response.json({ choices: [{ ...choice, message }] });
    },
    { preconnect: fetch.preconnect },
  );
  return createAligner(options, request);
}

const decision = {
  relation: "equivalent",
  target: "employer",
  reason: "Same direction and meaning.",
} as const;
const rejected = { relation: "uncertain", target: null };

test("Mastra gets a bounded, deterministic shortlist and a structured response schema", async () => {
  const many = catalogSchema.parse({
    mode: "learned",
    predicates: Array.from("hgfedcba", (suffix) => ({ ...employer, id: "choice" + suffix })),
  });
  const before = JSON.stringify(many);
  const alternatives = suggest(term, many);
  expect(alternatives.map((x) => x.id)).toEqual(["choicea", "choiceb", "choicec", "choiced", "choicee"]);
  expect(alternatives).toEqual(suggest(term, { ...many, predicates: many.predicates.toReversed() }));
  let payload = "";
  const good = { ...decision, target: "choicea" };
  const result = await mock(good, (body) => (payload = body))(
    {
      ...term,
      examples: ["x".repeat(512) + "OVERFLOW", "two", "three", "OMITTED"],
    },
    many,
  );
  expect(result).toEqual(good);
  expect(JSON.parse(payload)).toMatchObject({
    model: options.chatModel,
    response_format: { type: "json_schema" },
  });
  expect(payload).not.toMatch(/choicef|OVERFLOW|OMITTED/);
  expect(JSON.stringify(many)).toBe(before);
  expect(await mock({ ...decision, target: "choicef" })(term, many)).toMatchObject(rejected);
});

test("inverse requires entities, distinct requires null, unknown IDs fail closed", async () => {
  const inverse = { ...decision, relation: "inverse" } as const;
  expect(await mock(inverse)(term, catalog)).toEqual(inverse);
  const scalar = catalogSchema.parse({ mode: "seeded", predicates: [{ ...employer, kind: "string" }] });
  expect(await mock(inverse)({ ...term, kind: "string" }, scalar)).toMatchObject(rejected);
  for (const override of [
    { target: "invented" },
    { target: null },
    { relation: "distinct" },
    { relation: "uncertain" },
  ]) {
    expect(await mock({ ...decision, ...override })(term, catalog)).toMatchObject(rejected);
  }
  const distinct = { ...decision, relation: "distinct", target: null } as const;
  expect(await mock(distinct)(term, catalog)).toEqual(distinct);
});

test("incompatible targets do not go to the provider", async () => {
  let requests = 0;
  const align = mock(decision, () => requests++);
  expect(await align({ ...term, kind: "boolean" }, catalog)).toMatchObject(rejected);
  expect(await align({ ...term, unit: "kg" }, catalog)).toMatchObject(rejected);
  expect(requests).toBe(0);
});

test("a model cannot substitute a target with an incompatible unit or kind", async () => {
  const typed = catalogSchema.parse({
    mode: "fixed",
    predicates: [
      { ...employer, id: "weight", kind: "number", unit: "kg", aliases: [] },
      { ...employer, id: "weightLb", kind: "number", unit: "lb", aliases: [] },
      { ...employer, id: "weightLabel", kind: "string", aliases: [] },
    ],
  });
  const weight: Term = { predicate: "weight", kind: "number", unit: "kg", examples: [] };
  for (const target of ["weightLb", "weightLabel"]) {
    let sent = "";
    const response = await mock({ ...decision, target }, (body) => (sent = body))(weight, typed);
    expect(sent).toContain("weight");
    expect(sent).not.toContain(target);
    expect(response).toMatchObject(rejected);
  }
});

test("provider failure returns a non-sensitive uncertain decision", async () => {
  const result = await mock(new Response("sensitive-provider-data", { status: 403 }))(term, catalog);
  expect(result).toMatchObject(rejected);
  expect(JSON.stringify(result)).not.toContain("sensitive-provider-data");
});

function definitions(count: number) {
  return catalogSchema.parse({
    mode: "learned",
    predicates: [
      ...Array.from({ length: count }, (_, i) => ({
        ...employer,
        id: "id" + String(i).padStart(2, "0"),
        aliases: [],
        description: "x".repeat(1000),
      })),
      { ...employer, id: "forbidden", kind: "number" },
      { ...employer, id: "incompatibleUnit", unit: "mg" },
    ],
  });
}

test("semantic budget counts only compatible definitions and never silently truncates the catalog", async () => {
  const batches: string[][] = [];
  const inference = {
    embed: async (texts: string[]) => {
      batches.push(texts);
      return texts.map(() => [1, 2]);
    },
  };
  const input = { ...term, examples: ["a".repeat(5000), "b".repeat(5000), "c".repeat(5000)] };
  await expect(semanticSuggestions(input, definitions(65), inference, 2, 1)).rejects.toMatchObject({
    status: 413,
  });
  expect(await semanticSuggestions(input, definitions(0), inference, 2, 1)).toEqual([]);
  expect(batches).toHaveLength(0);
  const result = await semanticSuggestions(input, definitions(64), inference, 2, 1);
  expect(batches).toHaveLength(1);
  expect(batches[0]).toHaveLength(65);
  expect(batches[0]?.[0]).toContain(term.predicate);
  expect(batches[0]?.every((row) => row.length <= 1024)).toBe(true);
  expect(batches[0]?.join(" ")).not.toMatch(/forbidden|incompatibleUnit/);
  expect(result.map((x) => x.id)).toEqual(["id00", "id01", "id02", "id03", "id04"]);
});

test("normalized prefix selection precedes full cosine ranking and zero prefixes use every candidate", async () => {
  const query = [1, 0, 10];
  // Row 16 has the best full match, but the worst prefix. Row 15's small
  // prefix magnitude is irrelevant after independent normalization.
  const vectors = [
    query,
    ...Array.from({ length: 15 }, () => [100, 0, -1000]),
    [0.023, 0, 0.1],
    [-0.1, 0, 10],
  ];
  const run = () => semanticSuggestions(term, definitions(17), { embed: async () => vectors }, 3, 2);
  const shortlist = await run();
  expect(shortlist[0]?.id).toBe("id15");
  expect(shortlist[0]?.score).toBeGreaterThan(0.99);
  expect(shortlist.map((x) => x.id)).not.toContain("id16");
  vectors[1] = [0, 0, -1];
  expect((await run())[0]?.id).toBe("id16");
  vectors[1] = [100, 0, -1000];
  vectors[0] = [0, 0, 1];
  vectors[17] = [-0.001, 0, 10];
  expect((await run())[0]?.id).toBe("id16");
});

test("malformed batches and provider errors are safe failures", async () => {
  const failure = { status: 502, message: "Definition embeddings unavailable or invalid" };
  const target = definitions(1);
  const valid = [1, 2];
  for (const batch of [
    [valid],
    [valid, valid, valid],
    [valid, [1]],
    [valid, [0, 0]],
    [[NaN, 2], valid],
    [valid, [Infinity, 2]],
  ]) {
    await expect(semanticSuggestions(term, target, { embed: async () => batch }, 2, 1)).rejects.toMatchObject(
      failure,
    );
  }
  const offline = {
    embed: async () => {
      throw new Error("secret");
    },
  };
  await expect(semanticSuggestions(term, target, offline, 2, 1)).rejects.toMatchObject(failure);
});

test("dense recommendations can introduce dissimilar approved IDs without displacing all lexical matches", async () => {
  const mixed = catalogSchema.parse({
    mode: "fixed",
    predicates: [
      ...Array.from("abcde", (letter) => ({ ...employer, id: "lex" + letter })),
      { ...employer, id: "payroll", aliases: [] },
      { ...employer, id: "staff", aliases: [] },
      { ...employer, id: "blocked", kind: "boolean", aliases: [] },
    ],
  });
  const dense = ["missing", "blocked", "payroll", "staff"].map((id) => ({
    id,
    score: 1,
    compatible: true,
    reason: "UNTRUSTED",
  }));
  const answer = { ...decision, target: "payroll" };
  let payload = "";
  const align = mock(answer, (body) => (payload = body));
  expect(await align(term, mixed)).toMatchObject(rejected);
  expect(await align(term, mixed, dense)).toEqual(answer);
  for (const id of ["lexa", "lexb", "lexc", "payroll", "staff"]) expect(payload).toContain(id);
  expect(payload).not.toMatch(/lexd|lexe|missing|blocked|UNTRUSTED/);
});
