import { synthetic, batch, clusters } from "./synthetic";
import { cpus, totalmem, release } from "node:os";
import { lstat, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Graph } from "../src/graph";
import { engine } from "../src/database";
import { normalize } from "../src/search";
import type { Inference } from "../src/types";
import { surfaces } from "../src/indexes";
import { denseSql } from "../src/retrieval";

// Run with bun --no-env-file scripts/benchmark.ts --rows 512 --queries 10 --dimensions 1024
const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    rows: { type: "string" },
    queries: { type: "string" },
    dimensions: { type: "string" },
    "index-dimensions": { type: "string" },
    seed: { type: "string" },
    store: { type: "string" },
    candidates: { type: "string" },
  },
});
function integer(flag: keyof typeof values, fallback: number, min: number, max: number) {
  const n = Number(values[flag] ?? fallback);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new Error(`--${flag} must be an integer in [${min}, ${max}]`);
  return n;
}
const rows = integer("rows", 512, 10, 25_000);
const queries = integer("queries", 10, 1, 10_000);
const candidates = integer("candidates", 160, 10, 1024);
const dimensions = integer("dimensions", 1024, 2, 65_536);
const indexDimensions = integer("index-dimensions", Math.min(dimensions, 256), 1, dimensions);
const seed = integer("seed", 731, 0, 0xffffffff);
const store = values.store ?? "mem";
if (store !== "mem" && store !== "surrealkv") throw new Error("--store must be mem or surrealkv");
const scope = "bench";
const at = "2026-06-01";
const plans = ["exact", "history", "dual"] as const;
type Plan = (typeof plans)[number];
const tiers = [
  { predicate: undefined, eligible: rows },
  { predicate: "narrow", eligible: 0 },
  { predicate: "rare", eligible: 0 },
  { predicate: "sparse", eligible: 0 },
];
function predicate(i: number) {
  // Offset disjoint progressions so even a small smoke test exercises each tier.
  if (i % 1000 === 0) return "sparse";
  if (i % 100 === 2) return "rare";
  return i % 10 === 1 ? "narrow" : "general";
}
for (const tier of tiers) {
  if (tier.predicate) {
    for (let i = 0; i < rows; i++) if (predicate(i) === tier.predicate) tier.eligible++;
  }
}

const { changed, encode, queryTexts } = synthetic(rows, queries, dimensions, seed);
const inference: Inference = {
  async embed(texts) {
    return texts.map(encode);
  },
  async extract() {
    throw new Error("Unexpected extraction");
  },
};

async function publish(g: Graph, base: number, start: number, size: number, round: number) {
  const operation = `batch${base}`;
  let text = "";
  const claims = Array.from({ length: size }, (_, j) => {
    const i = (start + j) % rows;
    const value = `sample${i + round * rows}`;
    const offset = text.length;
    text += value + "\n";
    return {
      subject: `subject${i}`,
      predicate: predicate(i),
      value: { scalar: value },
      validFrom: "2026-01-01",
      action: round ? "replace" : "assert",
      start: offset,
      end: offset + value.length,
    };
  });
  const receipt = await g.publish({
    operation,
    base,
    scope,
    claims,
    source: { id: operation, revision: "1", family: "synthetic", text },
  });
  if (receipt.created !== size || receipt.closed !== (round ? size : 0))
    throw new Error("Unexpected publication counts");
  return receipt.k;
}

async function flush(g: Graph, expected: number) {
  let count = 0;
  for (;;) {
    const n = await g.embeddings.drain(64);
    if (!n) break;
    count += n;
  }
  if (count !== expected) throw new Error(`Embedded ${count} of ${expected} documents`);
  await g.indexes.sync();
}

const now = () => performance.now();
function distribution(ms: number[]) {
  const sorted = [...ms].sort((a, b) => a - b);
  const p = (n: number) => sorted[Math.ceil(n * sorted.length) - 1] ?? null;
  return { p50: p(0.5), p95: p(0.95), p99: p(0.99) };
}
const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
function counts(values: string[]) {
  const map = new Map<string, number>();
  for (const value of values) map.set(value, 1 + (map.get(value) ?? 0));
  return Object.fromEntries(map);
}

type Attempt = {
  plan: Plan;
  snapshot: "current" | "old";
  tier: string;
  ms: number;
  error?: string;
  coverage?: string;
  used?: string;
  fallback?: string;
  facts?: string[];
  recall?: number;
  agreement?: boolean;
};

async function compare(
  g: Graph,
  k: number,
  snapshot: Attempt["snapshot"],
  tier: (typeof tiers)[number],
  round: number,
  revisions: Uint32Array,
) {
  const attempts: Attempt[] = [];
  // Alternate plan order so the first plan does not always pay cold-start costs.
  for (let i = 0; i < plans.length; i++) {
    const plan = plans[(round + i) % plans.length]!;
    const entry: Attempt = { plan, snapshot, tier: tier.predicate ?? "all", ms: 0 };
    attempts.push(entry);
    const query = queryTexts[round]!;
    const start = now();
    try {
      const result = await g.query(
        {
          at,
          k: snapshot === "old" ? k : undefined,
          predicate: tier.predicate,
          query,
          limit: 10,
          candidates,
          semantic: "strict",
          plan,
        },
        [scope],
      );
      entry.ms = now() - start;
      entry.coverage = result.coverage;
      entry.used = result.retrieval.used;
      entry.fallback = result.retrieval.fallback;
      if (result.k !== k || !result.semanticUsed || result.retrieval.requested !== plan)
        throw new Error("Invalid snapshot or retrieval mode");
      if (result.hits.some((h) => h.lexicalRank || h.exact)) throw new Error("Unexpected nonsemantic hit");
      for (const hit of result.hits) {
        const v = hit.segments[0]?.version;
        if (!v || !("scalar" in v.value)) throw new Error("Missing scalar proof");
        const i = Number(v.subject.slice("subject".length));
        const revision = snapshot === "old" ? 0 : revisions[i]!;
        if (
          v.value.scalar !== `sample${i + revision * rows}` ||
          (tier.predicate && v.predicate !== tier.predicate)
        )
          throw new Error("Stale or ineligible proof");
      }
      if (plan === "exact" && (result.approximate || result.hits.length !== Math.min(10, tier.eligible)))
        throw new Error("Invalid full-dimensional baseline");
      entry.facts = result.hits.map((h) => h.fact);
    } catch (error) {
      entry.ms ||= now() - start;
      entry.error = String(error).slice(0, 300);
    }
  }
  const truth = attempts.find((a) => a.plan === "exact")?.facts;
  if (truth)
    for (const a of attempts) {
      if (!a.facts) continue;
      a.recall = truth.filter((id) => a.facts!.includes(id)).length / truth.length;
      a.agreement = truth.length === a.facts.length && truth.every((id, i) => a.facts![i] === id);
    }
  return attempts;
}

function summarize(attempts: Attempt[]) {
  const { plan, snapshot, tier } = attempts[0]!;
  const eligible = tiers.find((t) => (t.predicate ?? "all") === tier)!.eligible;
  const expectedHits = Math.min(10, eligible);
  const successful = attempts.filter((a) => !a.error);
  const scores = attempts.filter((a) => a.recall !== undefined);
  const fallback = attempts.filter((a) => a.fallback || (plan !== "exact" && a.used === "exact"));
  const native = scores.filter((a) => !a.fallback && (a.used === "diskann" || a.used === "hnsw"));
  return {
    plan,
    snapshot,
    tier,
    eligible,
    expectedHits,
    requests: attempts.length,
    failures: attempts.length - successful.length,
    shortResults: successful.filter((a) => a.facts!.length < expectedHits).length,
    errors: counts(attempts.flatMap((a) => (a.error ? [a.error] : []))),
    fallbackCount: fallback.length,
    reasons: counts(fallback.map((a) => a.fallback ?? "exact")),
    coverage: counts(attempts.map((a) => a.coverage ?? "unknown")),
    used: counts(attempts.map((a) => a.used ?? "unknown")),
    latencyMs: distribution(attempts.map((a) => a.ms)),
    successfulPerSecond: (successful.length * 1000) / attempts.reduce((sum, a) => sum + a.ms, 0),
    scored: scores.length,
    recallAt10: mean(scores.map((a) => a.recall!)),
    orderedAgreementAt10: mean(scores.map((a) => Number(a.agreement))),
    nativeScored: native.length,
    nativeRecallAt10: mean(native.map((a) => a.recall!)),
    nativeLatencyMs: distribution(native.map((a) => a.ms)),
  };
}

async function benchmark(g: Graph) {
  const start = now();
  const { k } = await g.release({
    operation: "catalog",
    base: 0,
    catalog: {
      mode: "fixed",
      predicates: ["general", "narrow", "rare", "sparse"].map((id) => ({
        id,
        kind: "string",
        cardinality: "one",
      })),
    },
  });
  let current = k;
  for (let i = 0; i < rows; i += batch) current = await publish(g, current, i, Math.min(rows - i, batch), 0);
  const published = now();
  await flush(g, rows);
  const old = current;
  const readAttempts: Attempt[] = [];
  const writes = [];
  const revisions = new Uint32Array(rows);
  const ready = now();
  for (let round = 0; round < queries; round++) {
    const begin = now();
    current = await publish(g, current, round * changed, changed, round + 1);
    const committed = now();
    await flush(g, changed);
    writes.push({ k: current, commitMs: committed - begin, indexMs: now() - committed });
    for (let i = 0; i < changed; i++) revisions[(round * changed + i) % rows] = round + 1;
    const snapshots = ["current", "old"] as const;
    for (const snapshot of snapshots) {
      for (const tier of tiers) {
        readAttempts.push(
          ...(await compare(g, snapshot === "current" ? current : old, snapshot, tier, round, revisions)),
        );
      }
    }
  }
  const elapsedMs = now() - ready;
  const successful = readAttempts.filter((a) => !a.error).length;
  const groups = Map.groupBy(readAttempts, (a) => [a.tier, a.snapshot, a.plan].join("/"));
  return {
    environment: {
      bun: Bun.version,
      platform: process.platform,
      arch: process.arch,
      os: release(),
      cpu: cpus()[0]?.model,
      logicalCpus: cpus().length,
      ramBytes: totalmem(),
      surreal: engine,
      storage: store,
      peakRssKiB: process.resourceUsage().maxRSS,
    },
    workload: {
      rows,
      queriesPerCell: queries,
      dimensions,
      indexDimensions,
      candidates,
      seed,
      clusters,
      batch,
      at,
      predicates: tiers.map((t) => ({
        tier: t.predicate ?? "all",
        eligible: t.eligible,
        expectedHits: Math.min(10, t.eligible),
        fraction: t.eligible / rows,
      })),
      old,
      current,
      changedPerRound: changed,
      storedVersions: rows + changed * queries,
      method:
        "Serial Graph.query with rotating plan order. Each round commits and indexes replacements before current and pinned reads.",
      quality:
        "Recall denominator is min(10, eligible). Ordered agreement requires identical fact IDs in rank order. Failed pairs unscored. Native recall excludes fallbacks.",
    },
    setup: {
      publicationMs: published - start,
      indexMs: ready - published,
      readyRowsPerSecond: (rows * 1000) / (ready - start),
    },
    corrections: {
      batches: writes.length,
      commitMs: distribution(writes.map((w) => w.commitMs)),
      indexMs: distribution(writes.map((w) => w.indexMs)),
      committedRowsPerSecond: (changed * queries * 1000) / writes.reduce((sum, w) => sum + w.commitMs, 0),
    },
    mixed: {
      elapsedMs,
      requests: readAttempts.length,
      failures: readAttempts.length - successful,
      successfulReadsPerSecond: (successful * 1000) / elapsedMs,
      correctedRowsPerSecond: (queries * changed * 1000) / elapsedMs,
    },
    results: [...groups.values()].map(summarize),
  };
}

async function diskBytes(directory: string): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) bytes += await diskBytes(path);
    else if (entry.isFile()) bytes += (await lstat(path)).size;
  }
  return bytes;
}

// Only create disposable stores below this project's test directory. Keep the
// endpoint relative for SurrealKV on Windows, but check the canonical path on cleanup.
const parent = resolve(import.meta.dir, "../test");
if (store === "surrealkv" && (resolve("test") !== parent || (await realpath("test")) !== parent))
  throw new Error("Run the disk benchmark from the project root with a local test directory");
const root = store === "surrealkv" ? await mkdtemp("test/benchmark-") : undefined;
let graph: Graph | undefined;
try {
  graph = await Graph.open({
    graph: "offline_benchmark",
    endpoint: root ? "surrealkv://" + root + "/data" : "mem://",
    allowedScopes: [scope],
    model: "synthetic-clusters-v1",
    dimensions,
    indexDimensions,
    inference,
  });
  const result = await benchmark(graph);
  const plansUsed: Record<string, string[]> = {};
  for (const kind of ["live", "history"] as const) {
    const table = surfaces(scope)[kind];
    const query = queryTexts[0]!;
    const full = encode(query);
    const start = Date.parse(at);
    const args = {
      query,
      k: kind === "live" ? result.workload.current : result.workload.old,
      from: start,
      to: start + 86400000,
      scopes: [scope],
      limit: 10,
      throughout: false,
      plan: "dual" as const,
      semantic: "strict" as const,
      candidates,
    };
    const [plan] = await graph.db.query<[string]>("EXPLAIN " + denseSql(table, args, candidates), {
      ...args,
      full,
      prefix: normalize(full.slice(0, indexDimensions)),
    });
    if (!plan.includes("KnnScan")) throw new Error("Expected a native KNN scan for " + kind);
    plansUsed[kind] = plan
      .split("\n")
      .filter((line) => line.includes("KnnScan"))
      .map((s) => s.trim());
  }
  const disk = root ? { logicalFileBytesBeforeClose: await diskBytes(root) } : undefined;
  console.log(JSON.stringify({ ...result, disk, plansUsed }, null, 2));
  if (result.mixed.failures) process.exitCode = 1;
} finally {
  await graph?.close();
  if (root) {
    const path = await realpath(root);
    if (path !== resolve(root) || dirname(path) !== parent || !/^benchmark-[\w-]+$/.test(basename(path)))
      throw new Error("Unexpected benchmark directory, refusing cleanup");
    await rm(path, { recursive: true, maxRetries: 10, retryDelay: 100 });
  }
}
