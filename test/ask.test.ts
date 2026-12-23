import { afterEach, expect, test } from "bun:test";
import { Graph, type GraphConfig } from "../src/graph";
import { createAskModel } from "../src/ask-model";
import type { AskModel, AskPlan } from "../src/ask-contracts";

const scopes = ["public"],
  may = "2026-05-15",
  start = "2026-01-01";
const at = { at: may };
const question = "Who owns M?";
const usage = { inputTokens: 3, outputTokens: 2, costUsd: 0.002 };
const lookup: AskPlan = {
  intent: "lookup",
  mention: "M",
  steps: [{ predicate: "owner", direction: "out" }],
  terms: [],
  at: null,
  from: null,
  to: null,
  asOf: null,
};
function mock(overrides: Partial<AskModel> = {}): AskModel {
  return {
    plan: async () => ({ output: lookup, usage }),
    synthesize: async ({ candidates }) => ({
      output: { decision: "answer", ids: [candidates[0]!.id] },
      usage,
    }),
    ...overrides,
  };
}

let g: Graph;
afterEach(async () => await g?.close());
async function setup(config: Partial<GraphConfig> = {}) {
  g = await Graph.open({
    graph: "ask",
    endpoint: "mem://",
    model: "fixture",
    dimensions: 2,
    allowedScopes: [],
    askScopes: scopes,
    ...config,
  });
  await g.release({
    base: 0,
    operation: "schema",
    catalog: {
      mode: "fixed",
      predicates: [
        ...["owner", "reports_to", "located_in", "responsible_for", "employer"].map((id) => ({
          id,
          kind: "entity",
          cardinality: "one",
        })),
        { id: "capacity", kind: "number", cardinality: "one", unit: "kg" },
      ],
    },
  });
}
async function put(
  subject: string,
  predicate: string,
  entity: string,
  other: Record<string, unknown> = {},
  authority = 1,
) {
  const base = (await g.catalog()).k;
  const text = subject + " " + predicate + " " + entity + ".";
  return g.publish({
    operation: "op-" + base,
    base,
    scope: "public",
    authority,
    source: { id: "r-" + base, revision: "1", family: "registry", text },
    claims: [
      { subject, predicate, value: { entity }, validFrom: start, start: 0, end: text.length, ...other },
    ],
  });
}
async function name(entity: string, target: string, kind = "alias", options: Record<string, unknown> = {}) {
  const base = (await g.catalog()).k,
    text = entity + " " + kind + " " + target;
  return g.identify(
    {
      operation: "name-" + base,
      base,
      scope: "public",
      source: { id: "n-" + base, revision: "1", family: "names", text },
      links: [{ kind, entity, target, validFrom: start, start: 0, end: text.length, ...options }],
    },
    scopes,
  );
}
const ask = (question: string, options: Record<string, unknown> = {}) =>
  g.ask({ question, ...options }, scopes);

test("time and knowledge bind once, including changes in the middle of a month", async () => {
  await setup();
  await put("M", "owner", "Atlas");
  await put("M", "owner", "Birch", { action: "replace", validFrom: "2026-03-12", validTo: "2026-03-21" });
  const prior = await ask("Who owned M in March 2026?", { k: 2 });
  expect(prior.answer).toContain("Atlas");
  expect(prior.citations).toHaveLength(1);
  const current = await ask("Who owned M in March 2026?");
  expect(current.status).toBe("answered");
  expect(current.answer).toContain("Birch");
  expect(current.claims).toHaveLength(3);
  expect(
    current.citations.map((c) => [c.from, c.to, c.quote]).sort((a, b) => Number(a[0]) - Number(b[0])),
  ).toEqual([
    [Date.parse("2026-03-01"), Date.parse("2026-03-12"), "M owner Atlas."],
    [Date.parse("2026-03-12"), Date.parse("2026-03-21"), "M owner Birch."],
    [Date.parse("2026-03-21"), Date.parse("2026-04-01"), "M owner Atlas."],
  ]);
  expect((await ask("Who owned M on 2026-03-21?")).answer).not.toContain("Birch");
  expect((await ask("Who owned M in March 2026 as of 2000-01-01T00:00:00Z?")).k).toBe(0);
  await expect(ask("Who owns M on 2026-01-01?", at)).rejects.toThrow("different valid times");
  await expect(ask(question, { k: 1, asOf: "2026-01-01T00:00:00Z" })).rejects.toThrow();
});

test("an inverse and forward walk cites the complete path only on its shared interval", async () => {
  await setup();
  await put("Avery", "responsible_for", "Project Atlas");
  await put("Avery", "reports_to", "Northstar", { validFrom: "2026-03-12", validTo: "2026-04-01" });
  const q = "Who was responsible for Project Atlas in March 2026 and which organization did they report to?";
  const result = await ask(q);
  expect(result.status).toBe("answered");
  expect(result.trace.edgesVisited).toBe(2);
  expect(result.claims[0]).toMatchObject({
    citationIds: [1],
    from: Date.parse("2026-03-12"),
    to: Date.parse("2026-04-01"),
  });
  expect(result.claims[1]?.citationIds).toEqual([2]);
  expect(result.citations.map((c) => c.quote)).toEqual([
    "Avery responsible_for Project Atlas.",
    "Avery reports_to Northstar.",
  ]);
  expect(result.answer).toContain("Avery reports to Northstar");
  expect((await ask(q.replace("March", "April"))).status).toBe("insufficient");
  await put("Avery", "reports_to", "Birch");
  const dispute = await ask(q);
  expect(dispute.status).toBe("conflict");
  expect(
    dispute.citations
      .filter((c) => c.disputed)
      .map((c) => c.quote)
      .sort(),
  ).toEqual(["Avery reports_to Birch.", "Avery reports_to Northstar."]);
});

test("a temporal alias plus redirect carries both identity witnesses, and a tied alias asks for clarification", async () => {
  await setup();
  await put("person-a", "employer", "Northstar");
  await put("org-7", "located_in", "Chicago");
  await name("person-a", "Avery");
  await name("Northstar", "org-7", "redirect", { validFrom: "2026-03-02", validTo: "2026-04-01" });
  const question = "Where is Avery's employer located in March 2026?";
  const old = await ask(question);
  expect(old.answer).toContain("Chicago");
  expect(old.citations.map((c) => c.kind).sort()).toEqual(["fact", "fact", "identity", "identity"]);
  expect(old.citations.every((c) => c.from === Date.parse("2026-03-02"))).toBeTrue();
  await name("person-b", "Avery");
  const uncertain = await ask(question);
  expect(uncertain.status).toBe("ambiguous");
  expect(uncertain.choices).toEqual(["person-a", "person-b"]);
  expect(uncertain.citations).toEqual([]);
  expect((await ask(question, { k: old.k })).answer).toBe(old.answer);
});

test("conflicts bypass selection, withdrawals and absent evidence never generate affirmative answers", async () => {
  let synthesized = false;
  await setup({
    askModel: mock({
      synthesize: async () => {
        synthesized = true;
        throw Error("unexpected");
      },
    }),
  });
  await put("M", "owner", "Atlas");
  await put("M", "owner", "Birch");
  const ambiguous = await ask(question, { ...at, useModel: true, limit: 1 });
  expect(ambiguous.status).toBe("conflict");
  expect(ambiguous.citations).toHaveLength(2);
  expect(ambiguous.claims.every((c) => c.disputed)).toBeTrue();
  expect(synthesized).toBeFalse();
  await put("M", "owner", "Birch", { action: "retract" });
  expect((await ask(question, { ...at, useModel: true })).status).toBe("insufficient");
  expect(synthesized).toBeFalse();
  await put("M", "owner", "Birch", { negative: true });
  const denied = await ask(question, at);
  expect(denied.answer).toContain("is not Birch");
  expect(denied.citations[0]?.negative).toBeTrue();
  expect((await ask("Who owns M in March?")).status).toBe("ambiguous");
});

test("a publication during model planning cannot change the captured answer or its accounting", async () => {
  await setup({
    askModel: mock({
      plan: async () => {
        await put("M", "owner", "Birch", { action: "replace" });
        return { output: lookup, usage };
      },
    }),
  });
  await put("M", "owner", "Atlas");
  const captured = await ask(question, { ...at, useModel: true });
  expect(captured.k).toBe(2);
  expect(captured.answer).toContain("Atlas");
  expect((await ask(question, at)).answer).toContain("Birch");
  expect(captured.trace.usage).toEqual({ inputTokens: 6, outputTokens: 4, costUsd: 0.004 });
  expect(captured.trace.steps.map((s) => s.stage)).toEqual(["pin", "plan", "retrieve", "compose"]);
  expect((await g.catalog()).k).toBe(3);
});

test("a scalar endpoint is clipped to a reachable entity interval and preserves its unit", async () => {
  await setup();
  await put("M", "owner", "Atlas", { validFrom: "2026-03-12", validTo: "2026-04-01" });
  const text = "Atlas has a capacity of 12 kg.";
  await g.publish({
    base: 2,
    operation: "weight",
    scope: "public",
    source: { id: "scale", revision: "1", family: "scale", text },
    claims: [
      {
        subject: "Atlas",
        predicate: "capacity",
        value: { scalar: 12 },
        qualifiers: { unit: "kg" },
        validFrom: start,
        validTo: "2026-03-21",
        start: 0,
        end: text.length,
      },
    ],
  });
  const prompt = "What is the capacity of the owner of M in March 2026?";
  const result = await ask(prompt);
  expect(result.status).toBe("answered");
  expect(result.answer).toContain("12 (unit=kg)");
  expect(result.citations[1]).toMatchObject({
    from: Date.parse("2026-03-12"),
    to: Date.parse("2026-03-21"),
    quote: text,
  });
  expect(result.trace.reads.map((r) => r.route)).toEqual(["resolve", "path", "lookup"]);
  expect((await ask(prompt.replace("March", "April"))).status).toBe("insufficient");
  expect((await ask("What is the owner of the capacity of M?")).status).toBe("ambiguous");
});

test("model selection cannot omit supported changes, and limits explicitly mark partial answers", async () => {
  await setup({ askModel: mock() });
  await put("M", "owner", "Atlas");
  await put("M", "owner", "Birch", { action: "replace", validFrom: "2026-03-15" });
  const range = { from: "2026-03-01", to: "2026-04-01", useModel: true };
  const full = await ask(question, range);
  expect(full.claims.map((c) => c.text)).toEqual(["The owner of M is Atlas.", "The owner of M is Birch."]);
  const part = await ask(question, { ...range, limit: 1 });
  expect(part.status).toBe("partial");
  expect(part.claims).toHaveLength(1);
});

test("independent concurrent workflow runs retain their own scope, revision and valid time", async () => {
  await setup();
  await put("M", "owner", "Atlas");
  await put("M", "owner", "Birch", { action: "replace", validFrom: "2026-05-01" });
  const values = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      g.ask(
        { question, k: i % 3 === 0 ? 2 : 3, at: i % 3 === 1 ? start : may },
        i % 4 === 0 ? ["restricted"] : scopes,
      ),
    ),
  );
  for (const [i, response] of values.entries()) {
    expect(response.citations.map((c) => c.quote)).toEqual(
      i % 4 === 0 ? [] : [i % 3 === 2 ? "M owner Birch." : "M owner Atlas."],
    );
  }
});

test("invalid plans, ungrounded entities and invented citation IDs fail closed", async () => {
  let response: unknown;
  await setup({
    askModel: mock({
      plan: async () => ({ output: response as AskPlan, usage }),
      synthesize: async () => ({ output: { decision: "answer", ids: ["forged"] }, usage }),
    }),
  });
  await put("M", "owner", "Atlas");
  for (response of [
    { ...lookup, scope: "other" },
    { ...lookup, mention: "another" },
    { ...lookup, asOf: "2000-01-01T00:00:00Z" },
    { ...lookup, steps: [{ predicate: "invented", direction: "out" }] },
    { ...lookup, steps: Array(5).fill(lookup.steps[0]) },
    lookup,
  ]) {
    await expect(ask(question, { ...at, useModel: true })).rejects.toMatchObject({ status: 502 });
  }
  await expect(ask(question, { scope: "restricted" })).rejects.toThrow();
  expect((await g.catalog()).k).toBe(2);
});

test("an open-ended search expands sparse terms without crossing the model scope boundary", async () => {
  const output: AskPlan = {
    ...lookup,
    mention: null,
    steps: [],
    intent: "search",
    terms: ["unrelated", "Atlas", "Atlas"],
  };
  let encodes = 0;
  await setup({
    askModel: mock({ plan: async () => ({ output, usage }) }),
    allowedScopes: scopes,
    inference: {
      extract: async () => [],
      embed: async (texts) => {
        encodes++;
        return texts.map(() => [1, 0]);
      },
    },
  });
  await put("M", "owner", "Atlas");
  await g.embeddings.drain();
  const before = encodes;
  const expanded = await ask("Find Atlas", { useModel: true, ...at });
  expect(expanded.answer).toContain("Atlas");
  expect(expanded.trace.reads.map((r) => r.route)).toEqual(["search", "search"]);
  expect(encodes).toBe(before);
  const hybrid = await ask("Find Atlas", { semantic: "strict", ...at });
  expect(hybrid.trace.reads[0]?.semanticUsed).toBeTrue();
  expect(hybrid.trace.embeddingRequests).toBe(1);
  expect(hybrid.trace.usage.costUsd).toBeNull();
  await expect(g.ask({ question: "Find Atlas", semantic: "auto" }, ["restricted"])).rejects.toMatchObject({
    status: 403,
  });
  expect(encodes).toBe(before + 1);
});

test("real Mastra workflow and OpenRouter adapter accept only synthetic planning and selection responses", async () => {
  const prompts: string[] = [];
  const request = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const body = (await req.json()) as { stream?: boolean; messages: { content: string }[] };
      prompts.push(JSON.stringify(body.messages));
      const output = prompts.length === 1 ? lookup : { decision: "answer", ids: ["c1"] };
      const message = { role: "assistant", content: JSON.stringify(output) };
      const response = {
        choices: [{ index: 0, finish_reason: "stop", ...(body.stream ? { delta: message } : { message }) }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.01 },
      };
      return body.stream
        ? new Response("data: " + JSON.stringify(response) + "\n\ndata: [DONE]\n\n", {
            headers: { "Content-Type": "text/event-stream" },
          })
        : Response.json(response);
    },
    { preconnect: fetch.preconnect },
  );
  const askModel = createAskModel(
    { apiKey: "synthetic", chatModel: "fixture/chat", timeoutMs: 3000 },
    request,
  );
  await setup({ askModel });
  await put("M", "owner", "Atlas");
  const result = await ask(question, { useModel: true, ...at });
  expect(result.answer).toContain("Atlas");
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).not.toContain("Atlas");
  expect(prompts[1]).toContain("Atlas");
  expect(prompts[1]).not.toContain("M owner Atlas.");
  expect(result.trace.usage).toEqual({ inputTokens: 20, outputTokens: 10, costUsd: 0.02 });
});
