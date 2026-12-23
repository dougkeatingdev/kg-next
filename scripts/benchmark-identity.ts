import { cpus, release } from "node:os";
import { parseArgs } from "node:util";
import { engine } from "../src/database";
import { Graph, proof } from "../src/graph";
import { batch, synthetic } from "./synthetic";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    rows: { type: "string" },
    queries: { type: "string" },
    dimensions: { type: "string" },
    "index-dimensions": { type: "string" },
    candidates: { type: "string" },
    seed: { type: "string" },
  },
});
const rows = Number(values.rows ?? 500);
const queries = Number(values.queries ?? 6);
if (!Number.isSafeInteger(rows) || rows < 20 || rows > 10_000)
  throw new Error("--rows must be in [20, 10000]");
if (!Number.isSafeInteger(queries) || queries < 1 || queries > 1000)
  throw new Error("--queries must be in [1, 1000]");

const seed = Number(values.seed ?? 731),
  dimensions = Number(values.dimensions ?? 1024),
  indexDimensions = Number(values["index-dimensions"] ?? Math.min(512, dimensions)),
  candidates = Number(values.candidates ?? 320);
for (const [value, min, max] of [
  [seed, 0, 0xffffffff],
  [dimensions, 2, 8192],
  [indexDimensions, 1, dimensions],
  [candidates, 1, 1024],
] as const)
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new Error("Invalid benchmark configuration");
const { changed, encode, queryTexts } = synthetic(rows, queries, dimensions, seed);
const at = "2026-06-01",
  validFrom = "2026-01-01",
  scope = "bench";
const groupSize = Math.min(100, Math.floor(rows / 2));
const canonical = (i: number) => "person" + Math.floor(i / groupSize);
const subject = (i: number) => canonical(i) + (i % 2 ? "a" : "b");
const predicate = (i: number) => "link" + (i % groupSize);
const object = (i: number) => "sample" + i;
const fixture = (operation: string, text: string) => ({
  operation,
  scope,
  source: { id: operation, revision: "1", family: "synthetic", text },
});

async function publish(g: Graph, base: number, start: number, size: number, correction = false) {
  let text = "";
  const claims = Array.from({ length: size }, (_, j) => {
    const i = start + j,
      entity = object(i + (correction ? rows : 0));
    const offset = text.length;
    text += [subject(i), predicate(i), entity].join(" ") + "\n";
    return {
      subject: subject(i),
      predicate: predicate(i),
      value: { entity },
      validFrom,
      action: correction ? "replace" : "assert",
      start: offset,
      end: text.length - 1,
    };
  });
  const result = await g.publish({ ...fixture("facts" + base, text), base, claims });
  if (result.created !== size || result.closed !== (correction ? size : 0))
    throw new Error("Publication count mismatch");
  return result.k;
}

async function prepare(g: Graph) {
  const predicates = Array.from({ length: groupSize }, (_, i) => ({
    id: predicate(i),
    kind: "entity",
    cardinality: "one",
  }));
  let { k } = await g.release({ operation: "schema", base: 0, catalog: { mode: "fixed", predicates } });
  for (let i = 0; i < rows; i += batch) k = await publish(g, k, i, Math.min(batch, rows - i));

  // Two source names resolve to each canonical subject. Redirect objects on
  // both sides of the correction, so both snapshots require identity proofs.
  const redirects = new Map<string, string>();
  for (let i = 0; i < rows; i++) redirects.set(subject(i), canonical(i));
  for (let i = 0; i < Math.min(changed, 20); i++) {
    redirects.set(object(i), "original" + i);
    redirects.set(object(i + rows), "corrected" + i);
  }
  let text = "";
  const links = [...redirects].map(([entity, target]) => {
    const start = text.length;
    text += entity + " redirects to " + target + "\n";
    return { entity, target, kind: "redirect", validFrom, start, end: text.length - 1 };
  });
  const before = (await g.identify({ ...fixture("identity", text), base: k, links }, [scope])).k;
  const after = await publish(g, before, 0, changed, true);
  let embedded = 0;
  for (;;) {
    const n = await g.embeddings.drain(64);
    if (!n) break;
    embedded += n;
  }
  if (embedded !== rows + changed) throw new Error("Incomplete synthetic embeddings");
  await g.indexes.sync();
  return { before, after, redirects };
}

const modes = [
  { plan: "exact" },
  { plan: "history", budget: "fixed" },
  { plan: "history", budget: "adaptive" },
  { plan: "dual", budget: "fixed" },
  { plan: "dual", budget: "adaptive" },
] as const;
type Result = Awaited<ReturnType<Graph["query"]>>;
type Sample = {
  ms: number;
  recall: number;
  compared: number;
  returned: number;
  retrieval: Result["retrieval"];
};
const counts = (labels: string[]) =>
  Object.fromEntries([...new Set(labels)].map((k) => [k, labels.filter((x) => x === k).length]));
const mean = (values: (number | undefined)[]) => {
  const ns = values.filter((x): x is number => x !== undefined);
  return ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : null;
};

function summary(samples: Sample[]) {
  const ms = samples.map((s) => s.ms).sort((a, b) => a - b);
  const runs = samples.map((s) => s.retrieval);
  const recall = samples.map((s) => s.recall);
  return {
    recallAt10: mean(recall),
    recallByQuery: recall,
    latencyMs: { p50: ms[Math.ceil(0.5 * ms.length) - 1], p95: ms[Math.ceil(0.95 * ms.length) - 1] },
    surfaces: counts(runs.map((r) => r.used)),
    routes: counts(runs.flatMap((r) => (r.route ? [r.route] : []))),
    fallbacks: counts(runs.flatMap((r) => (r.fallback ? [r.fallback] : []))),
    meanPool: mean(runs.map((r) => r.pool)),
    meanPasses: mean(runs.map((r) => r.passes)),
    expansions: counts(runs.flatMap((r) => r.expansions ?? [])),
    meanReconciled: mean(runs.map((r) => r.reconciled)),
    evidenceChecked: samples.reduce((n, s) => n + s.returned, 0),
    exactEvidenceMatched: samples.reduce((n, s) => n + s.compared, 0),
  };
}

async function benchmark(g: Graph) {
  const { before, after, redirects } = await prepare(g);
  const results: (ReturnType<typeof summary> & {
    k: number;
    subject: string | null;
    plan: string;
    budget?: string;
  })[] = [];
  for (const k of [before, after])
    for (const selector of [undefined, canonical(0)]) {
      const samples = modes.map(() => [] as Sample[]);
      for (const [round, query] of queryTexts.entries()) {
        const runs = new Map<number, { result: Result; ms: number }>();
        // Rotate ordering to distribute initial index and cache costs.
        for (let n = 0; n < modes.length; n++) {
          const index = (round + n) % modes.length;
          const start = performance.now();
          const result = await g.query(
            { ...modes[index], k, at, subject: selector, query, semantic: "strict", candidates, limit: 10 },
            [scope],
          );
          runs.set(index, { result, ms: performance.now() - start });
        }
        const baseline = runs.get(0)!.result;
        if (baseline.approximate || baseline.hits.length !== 10 || baseline.retrieval.used !== "exact")
          throw new Error("Invalid full-dimensional reference");
        const reference = new Map(
          baseline.hits.map((hit) => [hit.fact, JSON.stringify(hit.segments.map(proof))]),
        );
        for (const [index, { result, ms }] of runs) {
          if (
            result.k !== k ||
            !result.semanticUsed ||
            result.retrieval.requested !== modes[index]!.plan ||
            new Set(result.hits.map((hit) => hit.fact)).size !== result.hits.length
          )
            throw new Error("Invalid query response");
          let compared = 0;
          for (const hit of result.hits) {
            const v = hit.segments[0]?.version;
            if (
              !v?.identity ||
              hit.segments.length !== 1 ||
              hit.exact ||
              hit.lexicalRank ||
              !("entity" in v.value)
            )
              throw new Error("Missing identity proof or unexpected lexical vote");
            const original = v.identity.originalValue;
            const id = "entity" in original ? Number(/^sample(\d+)$/.exec(original.entity)?.[1]) : NaN;
            const i = id % rows;
            if (
              !Number.isInteger(id) ||
              id !== i + (k === after && i < changed ? rows : 0) ||
              v.identity.originalSubject !== subject(i) ||
              v.subject !== canonical(i) ||
              (selector && v.subject !== selector) ||
              v.predicate !== predicate(i) ||
              v.value.entity !== (redirects.get(object(id)) ?? object(id)) ||
              v.evidence[0]?.quote !== [subject(i), predicate(i), object(id)].join(" ")
            )
              throw new Error("Stale or misdirected evidence");
            if (reference.has(hit.fact)) {
              if (reference.get(hit.fact) !== JSON.stringify(hit.segments.map(proof)))
                throw new Error("Exact proof mismatch");
              compared++;
            }
          }
          samples[index]!.push({
            ms,
            recall: compared / reference.size,
            compared,
            returned: result.hits.length,
            retrieval: result.retrieval,
          });
        }
      }
      modes.forEach((mode, index) =>
        results.push({ k, subject: selector ?? null, ...mode, ...summary(samples[index]!) }),
      );
    }
  return { before, after, results };
}

const g = await Graph.open({
  graph: "identity_benchmark",
  endpoint: "mem://",
  model: "synthetic",
  dimensions,
  indexDimensions,
  allowedScopes: [scope],
  inference: {
    embed: async (texts) => texts.map(encode),
    extract: async () => {
      throw new Error("Unexpected extraction");
    },
  },
});
try {
  const report = await benchmark(g);
  console.log(
    JSON.stringify({
      runtime: {
        bun: Bun.version,
        engine,
        os: process.platform,
        release: release(),
        arch: process.arch,
        cpu: cpus()[0]?.model,
      },
      rows,
      queries,
      seed,
      dimensions,
      indexDimensions,
      candidates,
      changed,
      groupSize,
      ...report,
    }),
  );
} finally {
  await g.close();
}
