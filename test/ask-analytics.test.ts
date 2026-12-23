import { afterEach, expect, test } from "bun:test";
import { Graph } from "../src/graph";
import { analyticalPlan } from "../src/ask-analytics";
import { askSchema } from "../src/ask-contracts";

let g: Graph;
const scopes = ["public"];
const start = "2026-01-01",
  mid = "2026-04-01",
  end = "2026-08-01";
afterEach(async () => g?.close());
async function setup() {
  g = await Graph.open({
    endpoint: "mem://",
    graph: "analytics",
    model: "offline",
    dimensions: 2,
    allowedScopes: [],
  });
  await g.release({
    base: 0,
    operation: "release",
    catalog: {
      mode: "fixed",
      predicates: [
        { id: "owner", kind: "entity", cardinality: "one", inverse: "owns" },
        { id: "member", kind: "entity", cardinality: "set" },
      ],
    },
  });
}
async function put(
  base: number,
  subject: string,
  entity: string,
  validFrom = start,
  validTo = end,
  predicate = "owner",
  scope = "public",
  negative = false,
) {
  const text = subject + " " + predicate + " " + entity;
  await g.publish({
    base,
    operation: "op" + base,
    scope,
    source: { id: "s" + base, revision: "1", family: "r", text },
    claims: [
      { subject, predicate, value: { entity }, validFrom, validTo, negative, start: 0, end: text.length },
    ],
  });
}
const ask = (question: string, extra: Record<string, unknown> = {}) => g.ask({ question, ...extra }, scopes);

test("exact counts deduplicate repeated facts and withhold totals on incomplete or disputed reads", async () => {
  await setup();
  await put(1, "M", "A", start, mid, "member");
  await put(2, "M", "A", mid, end, "member");
  await put(3, "M", "B", start, end, "member");
  await put(4, "M", "C", start, end, "member", "private");
  await put(5, "M", "D", start, end, "member", "public", true);
  const count = await ask("How many members does M have between 2026-01-01 and 2026-08-01?");
  expect(count.analytics?.count).toBe(2);
  expect((await ask("Count M\u2019s members", { at: mid })).analytics?.count).toBe(2);
  expect(count.citations.every((c) => c.scope === "public")).toBeTrue();
  const analytics = { kind: "count", entity: "M", predicate: "member" };
  const incomplete = await ask("Count members", { analytics, at: mid, limit: 1 });
  expect(incomplete.status).toBe("partial");
  expect(incomplete.analytics?.count).toBeUndefined();
  expect((await ask("Count members", { analytics, at: end })).analytics?.count).toBe(0);
  await put(6, "M", "First");
  await put(7, "M", "Other");
  const conflict = await ask("How many owners does M have?", { at: mid });
  expect(conflict.status).toBe("conflict");
  expect(conflict.analytics?.count).toBeUndefined();
});

test("two-day comparisons skip intervening disputes, timelines retain changes and followups reuse only missing fields", async () => {
  await setup();
  await put(1, "M", "Atlas", start, mid);
  await put(2, "M", "Birch", mid);
  await put(3, "M", "Rival", "2026-02-01", "2026-02-10");
  const compare = await ask("Compare the owner of M on 2026-01-01 and 2026-04-01");
  expect(compare.answer).toContain("differ");
  expect(compare.citations.map((c) => c.quote)).toEqual(["M owner Atlas", "M owner Birch"]);
  expect(compare.citations.every((c) => c.to - c.from === 86400000)).toBeTrue();
  const timeline = await ask("Timeline of the owner of M", { k: 3 });
  expect(timeline.citations.map((c) => c.from)).toEqual([Date.parse(start), Date.parse(mid)]);
  const context = { entity: "M", predicate: "owner", at: start };
  expect((await ask("What about on 2026-04-01?", { context })).answer).toContain("Birch");
  expect((await ask("Who owns N?", { context })).status).toBe("insufficient");
  await expect(ask("What about M?", { context: { ...context, k: 3 } })).rejects.toThrow();
  await expect(ask("Who owns M yesterday?", { at: start })).rejects.toThrow();
});

test("inverse plans preserve all disputes and connections cite the shortest chain", async () => {
  await setup();
  await put(1, "M", "Atlas");
  await put(2, "Atlas", "Corp");
  const connection = await ask("How are M and Corp connected?", { at: start });
  expect(connection.citations).toHaveLength(2);
  expect((await ask("What does Atlas own?", { at: start })).answer).toContain("M");
  expect((await ask("When did Atlas own M?")).citations.map((c) => [c.from, c.to])).toEqual([
    [Date.parse(start), Date.parse(end)],
  ]);
  await put(3, "M", "Rival");
  const response = await ask("What does Atlas own?", { at: start });
  expect(response.status).toBe("conflict");
  expect(response.citations.map((c) => c.quote).sort()).toEqual(["M owner Atlas", "M owner Rival"]);
});

test("UTC relative dates roll back across month, week and year boundaries", () => {
  function parse(period: string) {
    const question = "Who owns M " + period + "?";
    return analyticalPlan(askSchema.parse({ question }), {
      question,
      today: "2024-03-01",
      predicates: [{ id: "owner", aliases: [] }],
    })!.plan;
  }
  expect(parse("yesterday").at).toBe("2024-02-29");
  expect(parse("last week")).toMatchObject({ from: "2024-02-19", to: "2024-02-26" });
  expect(parse("last month")).toMatchObject({ from: "2024-02-01", to: "2024-03-01" });
  expect(parse("last year")).toMatchObject({ from: "2023-01-01", to: "2024-01-01" });
});

test("only the pinned, reviewed single-target alias is available to ask", async () => {
  g = await Graph.open({
    endpoint: "mem://",
    graph: "askmapping",
    model: "offline",
    dimensions: 2,
    allowedScopes: [],
  });
  await g.release({
    base: 0,
    operation: "release",
    catalog: { mode: "learned", predicates: [{ id: "member", kind: "entity", cardinality: "set" }] },
  });
  await put(1, "M", "Atlas", start, end, "participant");
  const request = {
    scope: "public",
    snapshot: 2,
    plan: { predicate: "participant", rules: [{ target: "member" }] },
  };
  const preview = await g.crosswalk({ ...request, action: "preview" }, scopes);
  if (!("fingerprint" in preview)) throw Error("Missing preview");
  await g.crosswalk(
    {
      ...request,
      action: "apply",
      base: 2,
      operation: "review",
      reviewer: "owner",
      reviewed: true,
      fingerprint: preview.fingerprint,
      cursor: preview.cursor,
    },
    scopes,
  );
  const question = "How many participants does M have?";
  expect((await ask(question, { at: start, k: 2 })).status).toBe("ambiguous");
  expect((await ask(question, { at: start })).analytics?.count).toBe(1);
  expect((await ask("What is the participant of M?", { at: start })).answer).toContain("Atlas");
});

test("analytics bind pronouns and reject conflicting operations or natural selectors", async () => {
  await setup();
  await put(1, "A", "Bob", start, end, "member");
  await put(2, "A", "Bob");
  const context = { entity: "A", at: start };
  const question = "How many members does it have?";
  expect((await ask(question, { context })).analytics?.count).toBe(1);
  const missing = await ask(question, { at: start });
  expect(missing.status).toBe("ambiguous");
  expect(missing.analytics?.count).toBeUndefined();
  const analytics = { entity: "A", predicate: "member", kind: "count" };
  expect((await ask("Give me the result", { analytics, at: start })).analytics?.count).toBe(1);
  expect((await ask("How many members does A have?", { analytics, at: start })).analytics?.count).toBe(1);
  for (const extra of [{ entity: "B" }, { kind: "timeline" }, { predicate: "owner" }]) {
    await expect(
      ask("How many members does A have?", { at: start, analytics: { ...analytics, ...extra } }),
    ).rejects.toThrow("different");
  }
  await expect(
    ask("Timeline of the owner of B", { analytics: { kind: "timeline", predicate: "owner", entity: "A" } }),
  ).rejects.toThrow("different");
  await expect(
    ask("Compare the member of B on 2026-01-01 and 2026-04-01", {
      analytics: { ...analytics, kind: "compare", dates: [start, mid] },
    }),
  ).rejects.toThrow("different");
  const inverse = await ask("What does it own?", { context: { entity: "Bob", at: start } });
  expect(inverse.trace.plan.steps).toEqual([{ predicate: "owner", direction: "in" }]);
  expect(inverse.citations.map((c) => c.quote)).toEqual(["A owner Bob"]);
});
