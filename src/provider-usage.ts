import type { AskUsage } from "./ask-contracts";

// OpenRouter reports different token fields by modality. Preserve zero and
// leave unreported costs unknown, including when only search units are supplied.
export function readUsage(body: unknown): AskUsage {
  const u = (body as { usage?: Record<string, unknown> } | null)?.usage;
  const count = (n: unknown) => (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null);
  const outputTokens = count(u?.output_tokens ?? u?.completion_tokens);
  const total = count(u?.total_tokens);
  const inputTokens =
    count(u?.input_tokens ?? u?.prompt_tokens) ??
    (total !== null && (outputTokens ?? 0) <= total ? total - (outputTokens ?? 0) : null);
  const cost = u?.cost;
  return {
    inputTokens,
    outputTokens,
    costUsd: typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : null,
  };
}
