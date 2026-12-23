import { z } from "zod";

export function modelUsage(metadata: unknown, tokens: { inputTokens?: number; outputTokens?: number }) {
  const provider = z
    .object({
      promptTokens: z.number().int().nonnegative().optional(),
      completionTokens: z.number().int().nonnegative().optional(),
      cost: z.number().finite().nonnegative().optional(),
    })
    .safeParse(metadata).data;
  // The SDK can supply zero counters even when the provider reported no usage.
  const count = (n: number | undefined) => (n !== undefined && Number.isSafeInteger(n) && n > 0 ? n : null);
  return {
    inputTokens: count(provider?.promptTokens ?? tokens.inputTokens),
    outputTokens: count(provider?.completionTokens ?? tokens.outputTokens),
    costUsd: provider?.cost ?? null,
  };
}
