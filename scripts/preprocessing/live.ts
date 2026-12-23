import { AsyncLocalStorage } from "node:async_hooks";
import { digest } from "../../src/contracts";
import type { ExtractionUsage } from "../../src/inference";
import type { Inference } from "../../src/types";
import type { Prepared } from "./plan";
import type { Draft, Job } from "./run";

type Usage = Parameters<ExtractionUsage>[0];

// Charge at the HTTP boundary as well as budgeting logical jobs. Attribute
// usage to its own checkpoint even if several requests finish out of order.
export function metered(maxCalls: number, transport = fetch) {
  const current = new AsyncLocalStorage<string>();
  const calls = new Map<string, { status: string; ms?: number; usage?: Usage }>();
  let halted = false;
  const request = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const key = current.getStore();
      if (
        !key ||
        halted ||
        calls.size >= maxCalls ||
        calls.has(key) ||
        url !== "https://openrouter.ai/api/v1/chat/completions"
      )
        throw new Error("Extraction transport blocked");
      const entry = { status: "pending" };
      calls.set(key, entry);
      try {
        const response = await transport(input, { ...init, redirect: "error" });
        entry.status = String(response.status);
        if (response.ok) return response;
        if ([401, 402, 403, 404, 429].includes(response.status)) halted = true;
        void response.body?.cancel().catch(() => {});
      } catch {
        entry.status = init?.signal?.aborted ? "timeout" : "network";
        if (entry.status === "network") halted = true;
      }
      throw new Error("Extraction transport failed");
    },
    { preconnect: transport.preconnect },
  );
  const onUsage: ExtractionUsage = (usage) => {
    const entry = calls.get(current.getStore() ?? "");
    if (entry) entry.usage = usage;
  };
  const extract = (inference: Pick<Inference, "extract">) => (job: Job) =>
    current.run(job.key, async () => {
      const start = performance.now();
      try {
        return await inference.extract(job.text, job.predicates);
      } finally {
        const entry = calls.get(job.key);
        if (entry) entry.ms = Math.round(performance.now() - start);
      }
    });
  function report(plans?: Prepared[]) {
    const keys = plans ? new Set(plans.flatMap((p) => p.chunks.map((c) => c.key))) : new Set(calls.keys());
    const entries = [...keys].flatMap((k) => calls.get(k) ?? []);
    const statuses: Record<string, number> = {};
    for (const { status } of entries) statuses[status] = (statuses[status] ?? 0) + 1;
    function coverage(field: keyof Usage) {
      const values = entries.flatMap((entry) => entry.usage?.[field] ?? []);
      return {
        known: values.length,
        missing: keys.size - values.length,
        knownSubtotal: values.length ? values.reduce((sum, value) => sum + value, 0) : null,
      };
    }
    const usageCoverage = {
      inputTokens: coverage("inputTokens"),
      outputTokens: coverage("outputTokens"),
      costUsd: coverage("costUsd"),
    };
    function total({ missing, knownSubtotal }: ReturnType<typeof coverage>) {
      return missing ? null : (knownSubtotal ?? 0);
    }
    return {
      sent: entries.length,
      statuses,
      reported: entries.filter((e) => e.usage).length,
      requestMsSum: entries.reduce((sum, e) => sum + (e.ms ?? 0), 0),
      usageCoverage,
      inputTokens: total(usageCoverage.inputTokens),
      outputTokens: total(usageCoverage.outputTokens),
      costUsd: total(usageCoverage.costUsd),
    };
  }
  return { request, extract, onUsage, report };
}

// Paired agreement is a drift signal, never a quality score. Compare absolute
// evidence and claims, excluding the chunk numbers that changed by design.
export function agreement(baseline: Draft[], packed: Draft[]) {
  const candidates = new Map(packed.map((d) => [d.scope, d]));
  let paired = 0,
    shared = 0,
    baselineOnly = 0,
    packedOnly = 0;
  const keys = (d: Draft) => new Set(d.proposals.map(({ chunks, ...proposal }) => digest(proposal)));
  for (const original of baseline) {
    const candidate = candidates.get(original.scope);
    if (!candidate || candidate.source.text !== original.source.text) continue;
    paired++;
    const a = keys(original),
      b = keys(candidate);
    for (const key of a)
      if (b.has(key)) shared++;
      else baselineOnly++;
    for (const key of b) if (!a.has(key)) packedOnly++;
  }
  return { paired, shared, baselineOnly, packedOnly };
}
