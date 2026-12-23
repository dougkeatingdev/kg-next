import { expect, test } from "bun:test";
import { createAskModel } from "../src/ask-model";
import type { AskPlan } from "../src/ask-contracts";

const options = { apiKey: "fixture-only", chatModel: "fixture/model", timeoutMs: 3000 };
const input = {
  question: "Who employs Ava today?",
  today: "2026-05-10",
  predicates: [{ id: "employer", aliases: ["worksAt"] }],
};
const plan: AskPlan = {
  intent: "lookup",
  mention: "Ava",
  steps: [{ predicate: "employer", direction: "out" }],
  terms: [],
  at: input.today,
  from: null,
  to: null,
  asOf: null,
};
const evidence = {
  question: input.question,
  candidates: [
    { id: "a", text: "Ava works for Acme. [1]" },
    { id: "b", text: "Acme is a company. [2]" },
  ],
};

function mock(output: unknown, usage?: unknown) {
  const requests: { url: string; body: { stream?: boolean; tools?: unknown } }[] = [];
  const transport = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(url, init);
      const body = JSON.parse(await req.text());
      requests.push({ url: req.url, body });
      if (output instanceof Response) return output;
      const content = JSON.stringify(output);
      const message = { role: "assistant", content };
      const choice = { index: 0, finish_reason: "stop" };
      if (body.stream) {
        const chunk = { choices: [{ ...choice, delta: message }], usage };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return Response.json({ choices: [{ ...choice, message }], usage });
    },
    { preconnect: fetch.preconnect },
  );
  return { model: createAskModel(options, transport), requests };
}

test("plan uses the supplied local date and reports actual OpenRouter usage", async () => {
  const { model, requests } = mock(plan, {
    prompt_tokens: 71,
    completion_tokens: 22,
    total_tokens: 93,
    cost: 0.000123,
  });
  const result = await model.plan(input);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    url: "https://openrouter.ai/api/v1/chat/completions",
    body: {
      model: options.chatModel,
      response_format: { type: "json_schema" },
      temperature: 0,
      usage: { include: true },
    },
  });
  expect(requests[0]?.body.tools).toBeUndefined();
  expect(JSON.stringify(requests[0]?.body)).toContain(input.today);
  expect(result.output).toEqual(plan);
  expect(result.usage).toEqual({ inputTokens: 71, outputTokens: 22, costUsd: 0.000123 });
});

test("inverse paths can use aliases and an explicit zoned knowledge cutoff", async () => {
  const asOf = "2026-05-09T16:20:00+01:00";
  const path = {
    ...plan,
    intent: "path",
    mention: "Acme",
    steps: [{ predicate: "worksAt", direction: "in" }],
    asOf,
    at: null,
  };
  const result = await mock(path).model.plan({
    ...input,
    question: "Who works at Acme as known at " + asOf + "?",
  });
  expect(result.output).toMatchObject(path);
  expect(result.usage).toEqual({ inputTokens: null, outputTokens: null, costUsd: null });
});

test("planner cannot silently insert a cutoff or unknown catalog predicate", async () => {
  for (const output of [
    { ...plan, asOf: "2026-01-01T00:00:00Z" },
    { ...plan, asOf: input.today },
    { ...plan, steps: [{ predicate: "privateName", direction: "out" }] },
  ]) {
    await expect(mock(output).model.plan(input)).rejects.toThrow("Invalid ask plan");
  }
});

test("synthesis returns only ordered supplied citations, preserving a reported zero cost", async () => {
  const selection = { decision: "answer", ids: ["b", "a"] };
  const { model } = mock(selection, { prompt_tokens: 31, completion_tokens: 10, total_tokens: 41, cost: 0 });
  const result = await model.synthesize(evidence);
  expect(result.output).toMatchObject(selection);
  expect(result.usage).toEqual({ inputTokens: 31, outputTokens: 10, costUsd: 0 });
  for (const decision of ["ambiguous", "insufficient"]) {
    const abstain = { decision, ids: [] };
    expect((await mock(abstain).model.synthesize(evidence)).output).toMatchObject(abstain);
  }
});

test("synthesis rejects foreign, repeated and inconsistent citations", async () => {
  for (const output of [
    { decision: "answer", ids: ["unknown"] },
    { decision: "answer", ids: ["a", "a"] },
    { decision: "answer", ids: [] },
    { decision: "insufficient", ids: ["a"] },
  ]) {
    await expect(mock(output).model.synthesize(evidence)).rejects.toThrow("Invalid ask selection");
  }
});

test("a provider failure is not retried and the caller receives no provider data", async () => {
  const { model, requests } = mock(new Response("sensitive body", { status: 503 }));
  await expect(model.plan(input)).rejects.toThrow(/^Ask model request failed$/);
  expect(requests).toHaveLength(1);
});

test("invalid lookup direction and conflicting valid bounds are rejected", async () => {
  for (const output of [
    { ...plan, steps: [{ predicate: "employer", direction: "in" }] },
    { ...plan, from: input.today },
    { ...plan, at: null, from: input.today, to: input.today },
  ])
    await expect(mock(output).model.plan(input)).rejects.toThrow("Invalid ask plan");
});

test("deadline cancels an in-flight provider request", async () => {
  let aborted = false;
  const stalled = Object.assign(
    (_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        const timer = setTimeout(() => reject(new Error("request not canceled")), 1000);
        init?.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            aborted = true;
            reject(new Error("aborted"));
          },
          { once: true },
        );
      }),
    { preconnect: fetch.preconnect },
  );
  const model = createAskModel({ ...options, timeoutMs: 100 }, stalled);
  await expect(model.plan(input)).rejects.toThrow(/^Ask model timed out$/);
  expect(aborted).toBe(true);
});
