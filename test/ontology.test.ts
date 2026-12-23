import { expect, test } from "bun:test";
import { catalogSchema, interpret, publishSchema, validateRelease } from "../src/contracts";
import { inversePredicate, isSubtype } from "../src/ontology";
import { Graph } from "../src/graph";

const types = [
  { id: "Person" },
  { id: "Staff", subTypeOf: ["Person"] },
  { id: "Engineer", subTypeOf: ["Staff"] },
  { id: "Company" },
];
const relation = {
  id: "employer",
  kind: "entity",
  cardinality: "one",
  aliases: ["worksAt"],
  domain: "Person",
  range: "Company",
  inverse: "employs",
};
const catalog = catalogSchema.parse({ mode: "fixed", types, predicates: [relation] });
const empty = catalogSchema.parse({ mode: "fixed", predicates: [] });
const period = { validFrom: "2026-01-01", validTo: "2027-01-01" };
const source = { id: "x", revision: "1", family: "registry", text: "Acme employs Jane" };
const claim = {
  subject: "Acme",
  predicate: "employs",
  value: { entity: "Jane" },
  ...period,
  start: 0,
  end: source.text.length,
};
const input = { base: 0, operation: "example", source, scope: "public", claims: [claim] };

test("ontology validates declared acyclic ancestry, names and immutable meaning", () => {
  validateRelease(empty, catalog);
  expect(isSubtype(catalog, "Engineer", "Person")).toBe(true);
  expect(isSubtype(catalog, "Person", "Staff")).toBe(false);
  expect(inversePredicate(catalog, "employs")).toBe("employer");
  for (const changes of [
    { types: [...types, { id: "Person" }] },
    { types: [...types, { id: "A", subTypeOf: ["B"] }, { id: "B", subTypeOf: ["A"] }] },
    { types: [...types, { id: "A", subTypeOf: ["B"] }] },
    { predicates: [{ ...relation, inverse: "worksAt" }] },
    { predicates: [relation, { ...relation, id: "other", aliases: [] }] },
    { predicates: [{ ...relation, kind: "string" }] },
    { predicates: [{ ...relation, domain: "Missing" }] },
    { predicates: [{ ...relation, qualifiers: [{ id: "unit", kind: "number" }] }] },
  ])
    expect(() => validateRelease(empty, catalogSchema.parse({ ...catalog, ...changes }))).toThrow();
  for (const update of [{ range: "Staff" }, { domain: "Staff" }, { inverse: "hires" }, { qualifiers: [] }]) {
    expect(() =>
      validateRelease(catalog, catalogSchema.parse({ ...catalog, predicates: [{ ...relation, ...update }] })),
    ).toThrow();
  }
  expect(() => validateRelease(catalog, { ...catalog, types: types.map((t) => ({ id: t.id })) })).toThrow();
});

test("inverse claims keep source orientation and share the canonical slot and fact", () => {
  const result = interpret(publishSchema.parse(input), catalog, 1);
  const direct = interpret(
    publishSchema.parse({
      ...input,
      claims: [{ ...claim, predicate: "worksAt", subject: "Jane", value: { entity: "Acme" } }],
    }),
    catalog,
    1,
  );
  expect(result.changes).toEqual(direct.changes);
  expect(result.observations[0]!.claim).toMatchObject(claim);
  expect(result.changes[0]!.evidence[0]!.observation).toBe(result.observations[0]!.uid);
});

test("typed qualifiers close the allowed keys, require canonical strings and enforce units", () => {
  const schema = catalogSchema.parse({
    mode: "fixed",
    predicates: [
      {
        id: "price",
        kind: "number",
        unit: "USD",
        cardinality: "one",
        qualifiers: [
          { id: "amount", kind: "number", required: true },
          { id: "paid", kind: "boolean" },
          { id: "asOf", kind: "date" },
        ],
      },
    ],
  });
  validateRelease(empty, schema);
  const valid = { unit: "USD", amount: "2.5", paid: "false", asOf: "2024-02-29" };
  const submit = (qualifiers: Record<string, string>) =>
    interpret(
      publishSchema.parse({
        ...input,
        claims: [{ ...claim, predicate: "price", value: { scalar: 1 }, qualifiers }],
      }),
      schema,
      1,
    );
  expect(submit(valid).changes).toHaveLength(1);
  for (const bad of [
    { unit: "USD" },
    { ...valid, unit: "EUR" },
    { ...valid, amount: "2.50" },
    { ...valid, amount: "Infinity" },
    { ...valid, paid: "False" },
    { ...valid, asOf: "2026-02-29" },
    { ...valid, extra: "x" },
  ]) {
    expect(submit(bad).observations[0]!.disposition).toBe("quarantined");
  }
});

test("scope-local temporal types, inherited resolution and inverse selectors preserve proofs", async () => {
  const scopes = ["public", "private"];
  const g = await Graph.open({
    graph: "ontology",
    endpoint: "mem://",
    dimensions: 2,
    model: "fake",
    allowedScopes: scopes,
  });
  try {
    await g.release({ operation: "schema", base: 0, catalog });
    const identify = (base: number, scope: string, links: object[]) =>
      g.identify(
        {
          base,
          scope,
          operation: "links" + base,
          source: { ...source, id: "s" + base },
          links: links.map((link) => ({ ...period, start: 0, end: 1, ...link })),
        },
        scopes,
      );
    const person = { entity: "Jane", kind: "type", target: "Engineer" };
    const company = { entity: "Acme", kind: "type", target: "Company" };
    const mid = "2026-06-01";
    await identify(1, "private", [person, company]);
    await expect(g.publish({ ...input, base: 2 })).rejects.toThrow("domain");
    await identify(2, "public", [
      { ...person, entity: "employee" },
      { entity: "Jane", kind: "redirect", target: "employee" },
      { ...company, validTo: mid },
    ]);
    await expect(g.publish({ ...input, base: 3 })).rejects.toThrow("range");
    await identify(3, "public", [
      { ...company, validFrom: mid },
      { entity: "old", kind: "redirect", target: "Acme", validFrom: mid },
    ]);
    await g.publish({ ...input, base: 4 });
    const at = "2026-10-01";
    const q = {
      subject: "old",
      predicate: "employs",
      from: period.validFrom,
      to: period.validTo,
      query: "Jane",
      plan: "dual",
    };
    const result = await g.query(q, ["public"]);
    expect(result.retrieval.used).toBe("exact");
    expect(result.hits[0]!.segments[0]).toMatchObject({
      from: Date.parse(mid),
      version: { subject: "employee", predicate: "employer", value: { entity: "Acme" } },
    });
    expect((await g.query({ ...q, throughout: true }, scopes)).hits).toHaveLength(0);
    expect(
      (await g.diff({ before: 4, after: 5, at, subject: "old", predicate: "employs" }, scopes)).count,
    ).toBe(1);
    const step = { predicate: "employs", direction: "out" };
    expect((await g.path({ at, start: "Acme", steps: [step] }, scopes)).paths[0]!.nodes).toEqual([
      "Acme",
      "employee",
    ]);
    expect(
      (await g.resolveEntity({ at, mention: "Acme", neighbor: { ...step, entity: "Jane" } }, scopes))
        .windows[0]!.status,
    ).toBe("resolved");
    expect(
      (await g.resolveEntity({ at, mention: "Jane", type: "Person" }, ["public"])).windows[0]!.status,
    ).toBe("resolved");
    const schema = await g.schemaView({ at, entities: ["employee"] }, ["public"], true);
    expect(schema.catalog?.types).toEqual(types);
    expect(schema.memberships.map((m) => m.type).sort()).toEqual(["Engineer", "Person", "Staff"]);
  } finally {
    await g.close();
  }
});
