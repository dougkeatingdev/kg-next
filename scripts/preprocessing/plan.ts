import { digest } from "../../src/contracts";
import { planDocument } from "../../src/document";
import { extractionVersion } from "../../src/inference";
import type { CorpusCase } from "./input";

export const profiles = ["baseline", "packed"] as const;
export type Profile = (typeof profiles)[number];
const version = extractionVersion();

export function planCase({ request, seed }: CorpusCase, profile: Profile, model: string) {
  const { scope, source } = request;
  const { text } = source;
  const predicates = seed?.release.catalog.predicates.map((p) => p.id) ?? [];
  const chunkSize = profile === "packed" ? 24_000 : request.chunkSize;
  const overlap = request.overlap ?? Math.min(512, Math.floor(request.chunkSize / 4));
  const { slices } = planDocument(text, { ...request, chunkSize, overlap });
  // Share only identical model inputs inside a scope and immutable source revision.
  // A changed boundary elsewhere need not invalidate an unchanged slice.
  const namespace = digest([version, model, scope, source.id, source.revision, seed?.release.catalog]);
  const chunks = slices.flatMap(({ start, end }) => {
    const slice = text.slice(start, end);
    return slice.trim() ? [{ start, end, key: digest([namespace, slice]) }] : [];
  });
  const operation = "pre_" + digest([namespace, request, chunkSize, overlap, chunks]);
  return { request: { ...request, operation, chunkSize, overlap }, seed, predicates, model, chunks };
}

export type Prepared = ReturnType<typeof planCase>;

export function summarize(cases: Prepared[], previous: Set<string> = new Set()) {
  const seen = new Set(previous);
  let sourceUnits = 0,
    inputUnits = 0,
    windows = 0,
    calls = 0;
  for (const { request, chunks } of cases) {
    sourceUnits += request.source.text.length;
    for (const { key, start, end } of chunks) {
      windows++;
      if (seen.has(key)) continue;
      seen.add(key);
      calls++;
      inputUnits += end - start;
    }
  }
  return {
    documents: cases.length,
    sourceUnits,
    windows,
    calls,
    inputUnits,
    approxSourceTokens: Math.ceil(inputUnits / 4),
  };
}
