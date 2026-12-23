import { expect, test } from "bun:test";
import { createDecision } from "../src/decision";

const options = { apiKey: "private", model: "test/model", timeoutMs: 1000 };
const valid = { truncated: false, answers: { sufficient: { type: "noul", noul: 0.9 } } };
function mockRequest(handler: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  return Object.assign(handler, { preconnect: fetch.preconnect });
}

test("decides sufficiency using only the question and approved documents", async () => {
  let sent: Request | undefined;
  const decide = createDecision(
    options,
    mockRequest(async (url, init) => {
      sent = new Request(url, init);
      return Response.json({ ...valid, usage: { input_tokens: 10, output_tokens: 0, cost: 0.01 } });
    }),
  );
  expect(await decide("Who?", ["A", "B"])).toEqual({
    output: 0.9,
    usage: { inputTokens: 10, outputTokens: 0, costUsd: 0.01 },
  });
  expect(sent?.url).toBe("https://openrouter.ai/api/v1/decisions");
  expect(sent?.method).toBe("POST");
  expect(sent?.headers.get("authorization")).toBe("Bearer private");
  expect(sent?.redirect).toBe("error");
  expect(await sent?.json()).toEqual({
    model: options.model,
    state: JSON.stringify({ question: "Who?", evidence: ["A", "B"] }),
    questions: { sufficient: { type: "noul", instructions: expect.stringContaining("every hop") } },
  });
});

test("uses noul as the probability when confidence is present", async () => {
  for (const confidence of [0, 0.9627757183540502, 1]) {
    const sufficient = { ...valid.answers.sufficient, confidence };
    const decide = createDecision(
      options,
      mockRequest(async () => Response.json({ answers: { sufficient } })),
    );
    expect((await decide("Who?", ["A"])).output).toBe(0.9);
  }
});

test("preserves zero probability and missing usage", async () => {
  const decide = createDecision(
    options,
    mockRequest(async () =>
      Response.json({ truncated: false, answers: { sufficient: { type: "noul", noul: 0 } } }),
    ),
  );
  expect(await decide("Who?", ["A"])).toEqual({
    output: 0,
    usage: { inputTokens: null, outputTokens: null, costUsd: null },
  });
});

test("rejects incomplete, refused, malformed and failed decisions without retry or disclosure", async () => {
  for (const body of [
    { ...valid, truncated: true },
    { answers: {} },
    { ...valid, error: "private" },
    { ...valid, answers: { sufficient: { type: "refusal" } } },
    { answers: { deprecate: valid.answers.sufficient } },
    { answers: { sufficient: { ...valid.answers.sufficient, confidence: 1, extra: true } } },
    { answers: { sufficient: { type: "noul", confidence: 1 } } },
    ...[-0.1, 1.1, "0.9", null].map((confidence) => ({
      answers: { sufficient: { ...valid.answers.sufficient, confidence } },
    })),
    new Response('{"answers":{"sufficient":{"type":"noul","noul":0.9,"confidence":1e999}}}'),
    ...[-0.1, 1.1, "0.9", null].map((noul) => ({
      ...valid,
      answers: { sufficient: { type: "noul", noul } },
    })),
    new Response("private"),
    new Response("private", { status: 503 }),
    new Error("private"),
  ]) {
    let calls = 0;
    const decide = createDecision(
      options,
      mockRequest(async () => {
        calls++;
        if (body instanceof Error) throw body;
        return body instanceof Response ? body : Response.json(body);
      }),
    );
    await expect(decide("Who?", ["private"])).rejects.toThrow(/^Decision request failed$/);
    expect(calls).toBe(1);
  }
});

test("aborts the transport at the configured deadline", async () => {
  let aborted = false;
  const decide = createDecision(
    { ...options, timeoutMs: 20 },
    mockRequest(
      async (_, init) =>
        new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("private"));
          }),
        ),
    ),
  );
  await expect(decide("Who?", ["A"])).rejects.toThrow("Decision request failed");
  expect(aborted).toBe(true);
});

test("asks about replacement or termination only for deprecation", async () => {
  let body: unknown;
  const decide = createDecision(
    options,
    mockRequest(async (_, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json({ truncated: false, answers: { deprecate: { type: "noul", noul: 1 } } });
    }),
  );
  const question = "Alice works for A";
  const evidence = ["Alice left A."];
  expect((await decide(question, evidence, "deprecate")).output).toBe(1);
  expect(body).toEqual({
    model: options.model,
    state: JSON.stringify({ question, evidence }),
    questions: {
      deprecate: { type: "noul", instructions: expect.stringContaining("ended or was replaced") },
    },
  });
});
