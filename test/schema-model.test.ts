import { expect, test } from "bun:test";
import type { Fact } from "../web/model";
import { matchesSchema, schemaRows } from "../web/schema-model";

const fact: Fact = {
  id: "1",
  fact: "f",
  subject: "a",
  predicate: "works_for",
  value: { entity: "b" },
  from: 10,
  to: 20,
  negative: false,
  disputed: false,
  evidence: [],
  qualifiers: {},
  scope: "public",
};

test("catalog terms retain metadata and targets even without examples", () => {
  const [row, unused] = schemaRows([], {
    memberships: [],
    catalog: {
      mode: "fixed",
      predicates: [
        {
          id: "mass",
          kind: "number",
          cardinality: "one",
          unit: "kg",
          aliases: ["net_weight"],
          description: "Dry mass",
        },
        { id: "owner", kind: "entity", cardinality: "set", aliases: [], description: "" },
      ],
    },
  });
  expect(row).toMatchObject({ sources: ["Entity"], targets: ["Number"], cardinality: "one", facts: [] });
  expect(unused).toMatchObject({ sources: ["Entity"], targets: ["Entity"], cardinality: "set" });
  for (const query of ["  Net WEIGHT ", "KG", "dry_mass", "number", ""])
    expect(matchesSchema(row!, query)).toBe(true);
});

test("membership overlap is half-open and evaluated for each distinct segment", () => {
  const later = { ...fact, from: 30, to: 40 };
  const [row] = schemaRows([fact, { ...fact }, later], {
    memberships: [
      { entity: "a", type: "Former", from: 1, to: 10 },
      { entity: "a", type: "Gap", from: 20, to: 30 },
      { entity: "a", type: "Worker", from: 19, to: 31 },
      { entity: "a", type: "Advisor", from: 32, to: 34 },
      { entity: "b", type: "Public_company", from: 9, to: 23 },
    ],
  });
  expect(row).toMatchObject({
    sources: ["Advisor", "Worker"],
    targets: ["Entity", "Public_company"],
    facts: [fact, later],
  });
  expect(row?.cardinality).toBeUndefined();
  for (const query of ["works for", "entity", "advisor", "Public company"])
    expect(matchesSchema(row!, query)).toBe(true);
  expect(matchesSchema(row!, "former")).toBe(false);
});

test("sample labels override memberships and only positive undisputed facts contribute endpoint types", () => {
  const negative = { ...fact, id: "2", subject: "c", negative: true, value: { entity: "d" } };
  const disputed = { ...fact, id: "3", subject: "e", disputed: true, value: { entity: "f" } };
  const examples = [fact, negative, disputed];
  const [row] = schemaRows(
    examples,
    {
      memberships: [{ entity: "a", type: "Other", from: 1, to: 50 }],
    },
    (id) => id.toUpperCase(),
  );
  expect(row).toMatchObject({ sources: ["A"], targets: ["B"], facts: examples });
});

test("readers see scalar kinds without inferred cardinality", () => {
  for (const [scalar, kind, target] of [
    [false, "boolean", "Boolean"],
    [0, "number", "Number"],
    ["", "string", "String"],
  ] as const) {
    const [row] = schemaRows([{ ...fact, value: { scalar } }], { memberships: [] });
    expect(row?.kind).toBe(kind);
    expect(row?.targets).toEqual([target]);
    expect(row?.cardinality).toBeUndefined();
  }
});
