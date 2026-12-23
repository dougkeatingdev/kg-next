import { Graph } from "../../src/graph";
import { openDatabase } from "../../src/database";
import { Documents } from "../../src/ingestion";
import { claimPublisher } from "../../src/publication";
import { validExtractions } from "../../src/document";
import type { Extraction } from "../../src/types";
import type { ChunkCache } from "./cache";
import type { Prepared } from "./plan";

export async function parallel<T, R>(items: T[], workers: number, work: (item: T) => Promise<R>) {
  if (!Number.isInteger(workers) || workers < 1 || workers > 8) throw new Error("Use 1 to 8 workers");
  const out: R[] = [];
  let cursor = 0;
  let stopped = false;
  const running = Array.from({ length: Math.min(workers, items.length) }, async () => {
    while (!stopped && cursor < items.length) {
      const i = cursor++;
      try {
        out[i] = await work(items[i]!);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  });
  const results = await Promise.allSettled(running);
  for (const r of results) if (r.status === "rejected") throw r.reason;
  return out;
}

export type Job = { key: string; text: string; predicates: string[] };

// Only match the fixed errors in src/inference.ts. Never serialize provider details.
function failureCategory(error: unknown) {
  if (error instanceof DOMException && error.name === "TimeoutError") return "timeout";
  if (!(error instanceof Error)) return "unknown";
  switch (error.message) {
    case "Observation lacks a unique verbatim source span":
      return "grounding";
    case "Invalid observation interval":
      return "interval";
    case "Invalid extraction response":
      return "invalidResponse";
    case "Extraction timed out":
      return "timeout";
    case "OpenRouter extraction failed":
      return "generation";
    default:
      return "unknown";
  }
}

export async function fill(
  cases: Prepared[],
  cache: ChunkCache,
  workers: number,
  live?: { extract: (job: Job) => Promise<Extraction[]>; maxCalls: number },
) {
  if (live && (!Number.isSafeInteger(live.maxCalls) || live.maxCalls < 1))
    throw new Error("Invalid call cap");
  const jobs = new Map<string, Job>();
  for (const { request, predicates, chunks } of cases) {
    for (const { key, start, end } of chunks) {
      jobs.set(key, { key, text: request.source.text.slice(start, end), predicates });
    }
  }
  const rows = new Map<string, Extraction[]>();
  const all = [...jobs.values()];
  await parallel(all, workers, async ({ key, text }) => {
    const hit = await cache.get(key, text);
    if (hit) rows.set(key, hit);
  });
  const hits = rows.size;
  const missing = all.filter(({ key }) => !rows.has(key));
  // Allocate the budget in corpus order, independently of IO completion order.
  const selected = missing.slice(0, live?.maxCalls ?? 0);
  const failureCounts = {
    grounding: 0,
    interval: 0,
    invalidResponse: 0,
    timeout: 0,
    generation: 0,
    invalidRows: 0,
    unknown: 0,
  };
  let saturated = 0;
  if (live)
    await parallel(selected, workers, async ({ key, text, predicates }) => {
      let output: unknown;
      try {
        output = await live.extract({ key, text, predicates: [...predicates] });
      } catch (error) {
        failureCounts[failureCategory(error)]++;
        return;
      }
      if (!validExtractions(text, output)) {
        if (Array.isArray(output) && output.length >= 100) saturated++;
        else failureCounts.invalidRows++;
        return;
      }
      await cache.put(key, text, output);
      rows.set(key, output);
    });
  return {
    rows,
    stats: {
      hits,
      attempted: selected.length,
      failed: Object.values(failureCounts).reduce((sum, count) => sum + count, 0),
      failureCounts,
      saturated,
      deferred: missing.length - selected.length,
      attemptedInputUnits: selected.reduce((n, job) => n + job.text.length, 0),
    },
  };
}

export type Draft = Awaited<ReturnType<Graph["stageDocument"]>>;
type Checkpoints = ReadonlyMap<string, Extraction[]>;

function replay(item: Prepared, rows: Checkpoints) {
  const { request, model, predicates, chunks } = item;
  if (!chunks.every(({ key }) => rows.has(key))) throw new Error("Incomplete extraction checkpoints");
  let next = 0;
  const config = {
    documentScopes: [request.scope],
    extractionModel: model,
    inference: {
      async embed() {
        throw new Error("No embeddings during staging");
      },
      async extract(text: string, labels: string[]) {
        const chunk = chunks[next++];
        if (
          !chunk ||
          request.source.text.slice(chunk.start, chunk.end) !== text ||
          JSON.stringify(labels) !== JSON.stringify(predicates)
        )
          throw new Error("Mismatched extraction plan");
        return rows.get(chunk.key)!;
      },
    },
  };
  function verify(draft: Draft) {
    if (draft.failures.length || next !== chunks.length) throw new Error("Incomplete benchmark stage");
    return draft;
  }
  return { config, verify };
}

// A fresh graph per update keeps starting facts, identities and catalogs isolated.
export async function stagePrepared(
  item: Prepared,
  rows: Checkpoints,
  review?: (graph: Graph, draft: Draft) => Promise<void>,
) {
  const { request, seed } = item;
  const scopes = [request.scope];
  const { config, verify } = replay(item, rows);
  const graph = await Graph.open({
    graph: "corpus",
    endpoint: "mem://",
    dimensions: 2,
    model: "offline",
    allowedScopes: [],
    ...config,
  });
  try {
    if (seed) {
      await graph.release(seed.release);
      await graph.identify(seed.identify, scopes);
      if (seed.publish) await graph.publish(seed.publish);
    }
    const draft = verify(await graph.stageDocument(request, scopes));
    await review?.(graph, draft);
    return draft;
  } finally {
    await graph.close();
  }
}

// QA stages are draft-only, use an empty vocabulary and never publish. Amortize
// engine setup across scopes while keeping each extractor bound to one source.
export async function stageBatch(cases: Prepared[], rows: Checkpoints, workers: number) {
  if (!cases.length) return [];
  const db = await openDatabase("qa_drafts", "mem://");
  try {
    const fence = await claimPublisher(db, "offline");
    return await parallel(cases, workers, async (item) => {
      if (item.seed) return stagePrepared(item, rows);
      const { config, verify } = replay(item, rows);
      const documents = new Documents(db, config, new Set(), fence);
      return verify(await documents.stage(item.request, [item.request.scope]));
    });
  } finally {
    await db.close();
  }
}
