import type { RerankingModelV4 } from "@ai-sdk/provider";
import { rerank } from "ai";
import { z } from "zod";
import type { AskUsage } from "./ask-contracts";
import { readUsage } from "./provider-usage";

const responseSchema = z.object({
  model: z.string().trim().min(1),
  results: z.array(z.object({ index: z.int().nonnegative(), relevance_score: z.number() })),
});

export function createReranker(
  options: { apiKey: string; model: string; timeoutMs: number },
  request: typeof fetch = fetch,
) {
  const { apiKey, model: modelId, timeoutMs } = options;
  if (
    !apiKey.trim() ||
    !modelId.trim() ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2147483647
  )
    throw new Error("Invalid reranker configuration");

  return async (question: string, documents: string[]): Promise<{ output: number[]; usage: AskUsage }> => {
    let usage = readUsage(null);
    if (!documents.length) return { output: [], usage };

    // The OpenRouter SDK lacks a reranking model. Keep usage local to this call.
    const model: RerankingModelV4 = {
      specificationVersion: "v4",
      provider: "openrouter",
      modelId,
      async doRerank({ query, documents, topN, abortSignal }) {
        const response = await request("https://openrouter.ai/api/v1/rerank", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model: modelId, query, documents: documents.values, top_n: topN }),
          signal: abortSignal,
          redirect: "error",
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          throw new Error("Rerank request failed");
        }
        const body: unknown = await response.json();
        abortSignal?.throwIfAborted();
        const { results } = responseSchema.parse(body);
        const count = documents.values.length;
        if (
          results.length !== count ||
          results.some(({ index }) => index >= count) ||
          new Set(results.map(({ index }) => index)).size !== count
        )
          throw new Error("Invalid ranking");
        usage = readUsage(body);
        const ranking = results
          .map(({ index, relevance_score }) => ({ index, relevanceScore: relevance_score }))
          .sort((a, b) => b.relevanceScore - a.relevanceScore || a.index - b.index);
        return { ranking };
      },
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const result = await rerank({
        model,
        query: question,
        documents,
        topN: documents.length,
        maxRetries: 0,
        abortSignal: controller.signal,
      });
      return { output: result.ranking.map(({ originalIndex }) => originalIndex), usage };
    } catch {
      throw new Error("Reranking failed");
    } finally {
      clearTimeout(timer);
    }
  };
}
