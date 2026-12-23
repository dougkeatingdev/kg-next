import { expect, test } from "bun:test";
import { localPlan } from "../src/ask-local";
import type { PlanInput, AskPlan } from "../src/ask-contracts";

const predicates = ["owner", "employer", "located_in", "reports_to", "responsible_for"].map((id) => ({
  id,
  aliases: id === "owner" ? ["title holder"] : [],
}));
function ask(question: string, catalog: PlanInput["predicates"] = predicates) {
  return localPlan({ question, today: "2027-01-12", predicates: catalog });
}
const clarify: AskPlan = {
  intent: "clarify",
  mention: null,
  steps: [],
  terms: [],
  at: null,
  from: null,
  to: null,
  asOf: null,
};
const out = (predicate: string) => ({ predicate, direction: "out" as const });

test("ownership and property lookup preserve names and resolve aliases", () => {
  expect(ask("Who owns M on 2026-05-15?")).toEqual({
    ...clarify,
    intent: "lookup",
    mention: "M",
    steps: [out("owner")],
    at: "2026-05-15",
  });
  expect(ask("Who is the owner of M?")).toMatchObject({ mention: "M", steps: [out("owner")] });
  expect(ask("What is the title holder of Project Atlas?")).toMatchObject({
    mention: "Project Atlas",
    steps: [out("owner")],
  });
  expect(ask("What is the employer of Avery?")).toMatchObject({ mention: "Avery", steps: [out("employer")] });
  expect(ask("Who owns M today?").at).toBe("2027-01-12");
});

test("possessive and nested questions traverse in subject-first order", () => {
  const path: AskPlan = {
    ...clarify,
    intent: "path",
    mention: "Avery",
    steps: [out("employer"), out("located_in")],
  };
  expect(ask("Where is Avery’s employer located in March 2026?")).toEqual({
    ...path,
    from: "2026-03-01",
    to: "2026-04-01",
  });
  expect(
    ask("What is the location of the employer of Avery?", [
      { id: "located_in", aliases: ["location"] },
      { id: "employer", aliases: [] },
    ]),
  ).toEqual(path);
  expect(ask("Who is the owner of House of Atlas?").mention).toBe("House of Atlas");
  expect(ask("What is the owner of the employer of the owner of the employer of Avery?").steps).toEqual([
    out("employer"),
    out("owner"),
    out("employer"),
    out("owner"),
  ]);
  expect(ask("What is the owner of the owner of the owner of the owner of the owner of Avery?")).toEqual(
    clarify,
  );
});

test("responsibility uses inverse direction and requires its own approved predicate", () => {
  const text =
    "Who was responsible for Project Atlas in March 2026 and which organization did they report to?";
  expect(ask(text)).toEqual({
    ...clarify,
    intent: "path",
    mention: "Project Atlas",
    from: "2026-03-01",
    to: "2026-04-01",
    steps: [{ predicate: "responsible_for", direction: "in" }, out("reports_to")],
  });
  expect(ask(text, predicates.slice(0, 4))).toEqual(clarify);
  expect(ask("Who is responsible for Project Atlas?")).toMatchObject({
    intent: "path",
    steps: [{ predicate: "responsible_for", direction: "in" }],
  });
  expect(ask(text, predicates.slice(0, 3))).toEqual(clarify);
});

test("valid and knowledge dates stay independent across calendar boundaries", () => {
  const stamp = "2027-03-04T10:11:12.123Z";
  expect(ask("Who owned M in December 2026 as of " + stamp + "?")).toEqual({
    ...clarify,
    intent: "lookup",
    mention: "M",
    steps: [out("owner")],
    from: "2026-12-01",
    to: "2027-01-01",
    asOf: stamp,
  });
  expect(ask("As of 2026-01-01T00:00:00Z, who owns M?")).toMatchObject({
    at: null,
    from: null,
    to: null,
    asOf: "2026-01-01T00:00:00Z",
    mention: "M",
  });
  expect(ask("Who owned M on 2024-02-29?").at).toBe("2024-02-29");
});

test("unsupported dates, competing dates and ambiguous directed requests require clarification", () => {
  for (const cue of [
    "last year",
    "in March",
    "on 2026-02-29",
    "in 2025",
    "as of 2026-04-10",
    "as of 2026-04-10T10:15:00",
    "as of 2026-02-30T10:15:00Z",
    "on 4/10/26",
    "in June 2025 and in May 2026",
    "on 2026-01-01 on 2026-01-02",
    "before 2026-01-01",
  ]) {
    expect(ask("Who owns M " + cue + "?")).toEqual(clarify);
  }
  expect(ask("What is the chairman of M?")).toEqual(clarify);
  expect(ask("Who owns M and N?")).toEqual(clarify);
  expect(ask("Who owns M?", [])).toEqual(clarify);
  expect(ask("Who owns M?", [...predicates, { id: "other", aliases: ["owner"] }])).toEqual(clarify);
});

test("keyword search supplies only the requested phrase and explicit dates", () => {
  expect(ask("Search for Atlas maintenance logs in April 2026")).toEqual({
    ...clarify,
    intent: "search",
    terms: ["Atlas maintenance logs"],
    from: "2026-04-01",
    to: "2026-05-01",
  });
  expect(ask("offshore wind", [])).toEqual({ ...clarify, intent: "search", terms: ["offshore wind"] });
  expect(ask("shipping records yesterday")).toEqual(clarify);
  expect(ask("shipping records in summer")).toEqual(clarify);
});
