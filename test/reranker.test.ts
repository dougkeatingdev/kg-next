import { expect, test } from "bun:test";
import { createReranker } from "../src/reranker";

const options = { apiKey: "fixture-only", model: "fixture/model", timeoutMs: 3000 };
const documents = ["same", "same", "other"];
const row = (index: number, relevance_score = 0.2) => ({ index, relevance_score });

function fixture(reply: (req: Request) => Promise<Response>, timeoutMs = options.timeoutMs) {
  const requests: Request[] = [];
  const transport = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(url, init);
      requests.push(req);
      return reply(req);
    },
    { preconnect: fetch.preconnect },
  );
  return { rank: createReranker({ ...options, timeoutMs }, transport), requests };
}

test("reranks by score then original index, keeping duplicate documents distinct", async () => {
  const { rank, requests } = fixture(async () =>
    Response.json({
      model: options.model,
      results: [row(1), row(2, 0.7), row(0)],
      usage: { total_tokens: 123, cost: 0.01 },
    }),
  );
  expect(await rank("question", documents)).toEqual({
    output: [2, 0, 1],
    usage: { inputTokens: 123, outputTokens: null, costUsd: 0.01 },
  });
  expect(requests).toHaveLength(1);
  const req = requests[0]!;
  expect(req.url).toBe("https://openrouter.ai/api/v1/rerank");
  expect(req.method).toBe("POST");
  expect(req.redirect).toBe("error");
  expect(req.headers.get("authorization")).toBe("Bearer fixture-only");
  expect(await req.json()).toEqual({ model: options.model, query: "question", documents, top_n: 3 });
});

test("rejects incomplete, duplicate, invalid and non-finite results", async () => {
  for (const results of [
    [row(0), row(1)],
    [row(0), row(0), row(2)],
    [row(0), row(1), row(3)],
    [row(-1), row(1), row(2)],
    [row(0), row(1.5), row(2)],
    [row(0), row(1), row(2, NaN)],
    [row(0), row(1), { index: 2, relevance_score: "0.7" }],
  ]) {
    const { rank } = fixture(async () => Response.json({ model: options.model, results }));
    await expect(rank("question", documents)).rejects.toThrow("Reranking failed");
  }
});

test("does not retry or expose provider errors", async () => {
  for (const status of [200, 302, 429, 503]) {
    const { rank, requests } = fixture(async () => new Response("private details", { status }));
    await expect(rank("question", documents)).rejects.toThrow(/^Reranking failed$/);
    expect(requests).toHaveLength(1);
  }
});

test("aborts a slow transport", async () => {
  const { rank, requests } = fixture(
    ({ signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    30,
  );
  await expect(rank("question", documents)).rejects.toThrow("Reranking failed");
  expect(requests[0]?.signal.aborted).toBe(true);
});
