import { z } from "zod";
import { readUsage } from "./provider-usage";

export function createEmbedder(
  options: { apiKey: string; model: string; timeoutMs: number; dimensions?: number },
  request: typeof fetch = fetch,
) {
  const { apiKey, model, timeoutMs, dimensions } = options;
  if (
    !apiKey.trim() ||
    !model.trim() ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 2147483647
  )
    throw new Error("Invalid embedding configuration");
  const row = z.object({
    index: z.number().int().nonnegative(),
    embedding: z.array(z.number().finite()).min(1).max(65536),
  });
  return async (texts: string[], role: "query" | "document" | "context" = "document") => {
    if (!texts.length) return { output: [], usage: readUsage(null) };
    if (texts.some((text) => !text.trim())) throw new Error("Empty embedding input");
    const kind = role === "query" ? "query" : "document";
    const contextual = model === "perplexity/pplx-embed-v2-context-9b";
    // Only a single document's ordered sections may share contextual attention.
    const input =
      contextual && kind === "document" ? (role === "context" ? [texts] : texts.map((t) => [t])) : texts;
    const input_type =
      contextual || model.startsWith("nvidia/nemotron-3.5-embed-")
        ? kind
        : model.startsWith("cohere/")
          ? "search_" + kind
          : undefined;
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await request("https://openrouter.ai/api/v1/embeddings", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, input, input_type, dimensions, encoding_format: "float" }),
      signal,
      redirect: "error",
    }).catch(() => {
      throw new Error(signal.aborted ? "Embedding request aborted" : "Embedding request failed");
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`OpenRouter embeddings HTTP ${response.status}`);
    }
    const body: unknown = await response.json().catch(() => null);
    if (signal.aborted) throw new Error("Embedding request aborted");
    const result = z.object({ data: z.array(row).length(texts.length) }).safeParse(body);
    if (!result.success) throw new Error("Invalid OpenRouter embedding response");
    const width = dimensions ?? result.data.data[0]!.embedding.length;
    const output = result.data.data
      .sort((a, b) => a.index - b.index)
      .map(({ index, embedding }, i) => {
        if (index !== i) throw new Error("Invalid embedding indices");
        if (embedding.length !== width) throw new Error("Invalid OpenRouter embedding response");
        if (!embedding.some((v) => v !== 0)) throw new Error("Zero embedding vector");
        return embedding;
      });
    return { output, usage: readUsage(body) };
  };
}
