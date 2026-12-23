import { expect, test } from "bun:test";
import { catalogSchema, digest, Fault } from "../src/contracts";
import { identitySlots } from "../src/identity-slots";
import { identityWindows } from "../src/identity-view";
import { OPEN, type Value, type Version } from "../src/types";

const catalog = catalogSchema.parse({
  mode: "fixed",
  predicates: [
    { id: "owner", kind: "entity", cardinality: "one" },
    { id: "member", kind: "entity", cardinality: "set" },
    { id: "label", kind: "string", cardinality: "set" },
  ],
});
const qualifiers = { region: "north", unit: "desk" };
const one = (s: string) => digest([s, "owner", qualifiers]);
const member = (s: string, o: string) => digest([s, "member", qualifiers, { entity: o }]);
function version(subject: string, predicate: string, value: Value, from = 0, to = 30): Version {
  const base = [subject, predicate, qualifiers];
  const slot = digest(predicate === "member" || predicate === "label" ? [...base, value] : base);
  const fact = digest([...base, value, false]);
  return {
    subject,
    predicate,
    value,
    qualifiers,
    slot,
    fact,
    id: fact,
    from,
    to,
    knownFrom: 1,
    knownTo: OPEN,
    action: "assert",
    negative: false,
    scope: "public",
    authority: 1,
    evidence: [],
    catalog: 1,
    text: "",
  };
}
const redirect = (s: string, o: string, from = 0, to = 30) =>
  version(s, "@identity/redirect", { entity: o }, from, to);

test("a middle seed finds earlier and later contributors but no unrelated identity components", () => {
  const windows = identityWindows(
    [
      redirect("early", "root", 0, 10),
      redirect("seed", "root", 10, 20),
      redirect("late", "bridge", 20, 30),
      redirect("bridge", "root", 20, 30),
      redirect("other", "elsewhere"),
      redirect("object", "org"),
      {
        ...version("outside", "@identity/external", { scalar: "root" }),
        qualifiers: { namespace: "registry" },
      },
    ],
    0,
    30,
  );
  const seed = version("seed", "owner", { entity: "object" }, 10, 20);
  const result = identitySlots([seed, { ...seed, id: "duplicate" }], windows, catalog);
  expect(result.canonical).toEqual(new Set([one("root")]));
  expect(result.raw).toEqual(new Set(["early", "seed", "late", "bridge", "root"].map(one)));
});

test("selector follows each projection, retaining unmatched raw seeds and excluding impossible roots", () => {
  const windows = identityWindows(
    [
      redirect("seed", "A", 0, 10),
      redirect("seed", "B", 10, 20),
      redirect("A", "C", 10, 20),
      redirect("unrelated", "A", 10, 20),
      redirect("late", "A", 20, 30),
      redirect("key", "A", 0, 10),
    ],
    0,
    30,
  );
  const seed = version("seed", "owner", { entity: "X" }, 0, 20);
  const other = version("other", "owner", { entity: "Y" });
  expect(identitySlots([seed], windows, catalog)).toEqual({
    canonical: new Set([one("A"), one("B")]),
    raw: new Set(["seed", "A", "B", "key", "late"].map(one)),
  });
  expect(identitySlots([seed, other], windows, catalog, "key")).toEqual({
    canonical: new Set([one("A")]),
    raw: new Set(["seed", "A", "key", "other"].map(one)),
  });
  expect(identitySlots([seed], windows, catalog, "missing")).toEqual({
    canonical: new Set<string>(),
    raw: new Set([seed.slot]),
  });
});

test("set slots expand both endpoints within a single window and skip redirected object roots", () => {
  const windows = identityWindows(
    [
      redirect("a", "A", 0, 10),
      redirect("x", "X", 0, 10),
      redirect("b", "A", 10, 20),
      redirect("y", "X", 10, 20),
      redirect("c", "A", 20, 30),
      redirect("X", "Z", 20, 30),
    ],
    0,
    30,
  );
  const seed = version("a", "member", { entity: "x" }, 0, 10);
  const result = identitySlots([seed], windows, catalog);
  expect(result.canonical).toEqual(new Set([member("A", "X")]));
  expect(result.raw).toEqual(
    new Set([
      member("A", "X"),
      member("a", "X"),
      member("A", "x"),
      member("a", "x"),
      member("b", "X"),
      member("A", "y"),
      member("b", "y"),
    ]),
  );
});

test("scalar set members keep their original value and qualifiers even when the text matches a redirect", () => {
  const windows = identityWindows([redirect("a", "A"), redirect("x", "X")], 0, 30);
  const seed = version("a", "label", { scalar: "x" });
  const expected = digest(["A", "label", qualifiers, { scalar: "x" }]);
  expect(identitySlots([seed], windows, catalog)).toEqual({
    canonical: new Set([expected]),
    raw: new Set([seed.slot, expected]),
  });
});

function overBudget(run: () => unknown) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(Fault);
    expect((error as Fault).status).toBe(413);
    return;
  }
  throw new Error("Expected a rejected expansion");
}

test("work and distinct slot limits fail closed", () => {
  const seed = version("a", "member", { entity: "x" });
  const redirects = Array.from({ length: 710 }, (_, i) => [
    redirect("a" + i, "a"),
    redirect("x" + i, "x"),
  ]).flat();
  const windows = identityWindows(redirects, 0, 30);
  overBudget(() => identitySlots([seed], windows, catalog));
  const many = Array.from({ length: 25_001 }, (_, i) => ({ ...seed, slot: String(i) }));
  overBudget(() => identitySlots(many, [], catalog));
});
