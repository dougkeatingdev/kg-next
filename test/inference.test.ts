import { expect, test } from "bun:test";
import { createInference } from "../src/inference";
import { Graph, proof } from "../src/graph";

const options = {
  apiKey: "offline-test",
  chatModel: "example/chat",
  embeddingModel: "example/embed",
  dimensions: 2,
  timeoutMs: 5000,
};

function mockRequest(handler: (request: Request) => Response | Promise<Response>) {
  return Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => handler(new Request(input, init)),
    { preconnect: fetch.preconnect },
  );
}

test("embedding vectors match input order even if OpenRouter reorders the batch", async () => {
  const inference = createInference(
    options,
    mockRequest(async (request) => {
      expect(request.url).toBe("https://openrouter.ai/api/v1/embeddings");
      expect(request.headers.get("Authorization")).toBe("Bearer offline-test");
      expect(await request.json()).toEqual({
        model: options.embeddingModel,
        dimensions: 2,
        encoding_format: "float",
        input: ["A", "B"],
      });
      return Response.json({
        data: [
          { index: 1, embedding: [1, 0] },
          { index: 0, embedding: [3, 4] },
        ],
      });
    }),
  );
  expect(await inference.embed([])).toEqual([]);
  expect(await inference.embed(["A", "B"])).toEqual([
    [3, 4],
    [1, 0],
  ]);
});

test("incomplete, malformed or ambiguous batches fail as a whole", async () => {
  const good = { index: 0, embedding: [1, 0] };
  for (const data of [
    [good],
    [good, good],
    [good, { ...good, index: 2 }],
    ...[[1], [0, 0], ["1", 2], [null, 2]].map((embedding) => [good, { index: 1, embedding }]),
  ]) {
    const inference = createInference(
      options,
      mockRequest(() => Response.json({ data })),
    );
    await expect(inference.embed(["A", "B"])).rejects.toThrow();
  }
});

test("provider errors omit response bodies", async () => {
  const inference = createInference(
    options,
    mockRequest(() => new Response("sensitive", { status: 429 })),
  );
  await expect(inference.embed(["A"])).rejects.toThrow(/^OpenRouter embeddings HTTP 429$/);
});

const proposal = {
  subject: "Ava",
  predicate: "works_at",
  value: { entity: "Acme" },
  negative: true,
  validFrom: null,
  validTo: null,
  quote: "Ava does not work at Acme.",
};

function extractor(observation: unknown) {
  return createInference(
    options,
    mockRequest(async (request) => {
      expect(request.url).toBe("https://openrouter.ai/api/v1/chat/completions");
      const body = (await request.json()) as {
        model: string;
        stream?: boolean;
        response_format?: { type: string };
      };
      expect(body.model).toBe(options.chatModel);
      expect(body.response_format?.type).toBe("json_schema");
      const content = JSON.stringify({ observations: [observation] });
      const message = { role: "assistant", content };
      const choice = { index: 0, finish_reason: "stop" };
      if (body.stream) {
        const chunk = { choices: [{ ...choice, delta: message }] };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return Response.json({ choices: [{ ...choice, message }] });
    }),
  );
}

test("Mastra returns grounded proposals with locally calculated UTF-16 offsets", async () => {
  const prefix = "📌\n";
  const text = prefix + proposal.quote;
  const result = await extractor(proposal).extract(text, ["works_at"]);
  expect(result).toEqual([{ ...proposal, start: prefix.length, end: text.length }]);
});

test("Mastra document ingestion keeps negative statements in review until committed", async () => {
  const g = await Graph.open({
    graph: "agent_document",
    endpoint: "mem://",
    dimensions: options.dimensions,
    model: options.embeddingModel,
    extractionModel: options.chatModel,
    inference: extractor(proposal),
    documentScopes: ["public"],
    allowedScopes: [],
  });
  try {
    const scopes = ["public"];
    await g.release({
      operation: "catalog",
      base: 0,
      catalog: { mode: "fixed", predicates: [{ id: "works_at", kind: "entity", cardinality: "set" }] },
    });
    const prefix = "📄 Notice\n";
    const source = { id: "memo", revision: "1", family: "notices", text: prefix + proposal.quote };
    const result = await g.ingestDocument(
      { operation: "upload", scope: "public", source, validFrom: "2026-01-01" },
      scopes,
    );
    if (result.status !== "review") throw new Error("Expected review");
    expect(result.reasons).toEqual(["negation"]);
    expect(result.draft.proposals[0]).toMatchObject({ start: prefix.length, end: source.text.length });
    expect((await g.catalog()).k).toBe(1);
    await g.commitDocument(
      {
        operation: "approved",
        stage: result.draft.stage,
        base: 1,
        reviewer: "editor",
        selections: [{ index: 0 }],
      },
      scopes,
    );
    const { hits } = await g.query({ at: "2026-05-01", subject: proposal.subject }, scopes);
    expect(proof(hits[0]!.segments[0]!)).toMatchObject({
      negative: true,
      evidence: [
        {
          quote: proposal.quote,
          start: prefix.length,
          document: { model: options.chatModel, reviewer: "editor" },
        },
      ],
    });
    expect(
      (
        await g.path(
          { at: "2026-05-01", start: proposal.subject, steps: [{ predicate: "works_at", direction: "out" }] },
          scopes,
        )
      ).paths,
    ).toHaveLength(0);
  } finally {
    await g.close();
  }
});

test("ambiguous, invented and mismatched evidence is rejected", async () => {
  const text = proposal.quote;
  await expect(extractor(proposal).extract(text + text, [])).rejects.toThrow("span");
  await expect(extractor(proposal).extract("Unrelated sentence", [])).rejects.toThrow("span");
  await expect(extractor({ ...proposal, subject: "Eve" }).extract(text, [])).rejects.toThrow("span");
});

test("invalid settings fail before any inference request", () => {
  for (const override of [{ apiKey: " " }, { chatModel: "" }, { dimensions: 0 }, { timeoutMs: -1 }]) {
    expect(() => createInference({ ...options, ...override })).toThrow();
  }
});

test("embedding deadline aborts the underlying request", async () => {
  const inference = createInference(
    { ...options, timeoutMs: 25 },
    mockRequest(
      (request) =>
        new Promise<Response>((_, reject) => {
          const timer = setTimeout(() => reject(new Error("deadline not enforced")), 500);
          request.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new Error("aborted"));
            },
            { once: true },
          );
        }),
    ),
  );
  await expect(inference.embed(["A"])).rejects.toThrow("aborted");
});

test("invalid validity bounds fail before staging", async () => {
  const invalid = { ...proposal, validFrom: "2026-03-01", validTo: "2026-01-01" };
  await expect(extractor(invalid).extract(proposal.quote, [])).rejects.toThrow("interval");
});
