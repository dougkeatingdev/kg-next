import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildVariants,
  loadEnvConfig,
  options,
  runEnvBenchmark,
} from "../scripts/benchmark-env";
import type { Workload } from "../scripts/model-eval/corpus";

function sampleWorkload(): Workload {
  return {
    qa: [
      {
        scope: "scope_musique_1",
        question: "secret question one",
        documents: ["decoy one", "secret answer passage", "decoy two", "decoy three"],
      },
      {
        scope: "scope_lme_1",
        question: "secret question two",
        documents: ["decoy session", "secret memory session", "decoy session two"],
      },
      {
        scope: "scope_abs_1",
        question: "secret unanswerable",
        documents: ["irrelevant one", "irrelevant two", "irrelevant three"],
      },
    ],
    updates: [
      {
        scope: "update_1",
        id: "claim_dep_1",
        question: "secret prior triple",
        passage: "secret replacement passage",
      },
      {
        scope: "update_2",
        id: "claim_keep_1",
        question: "secret retained triple",
        passage: "secret compatible passage",
      },
    ],
    gold: new Map([
      ["scope_musique_1", { dataset: "musique", type: "2hop", abstain: false, relevant: [1] }],
      ["scope_lme_1", { dataset: "longmemeval", type: "single-session-user", abstain: false, relevant: [1] }],
      ["scope_abs_1", { dataset: "longmemeval", type: "single-session-user", abstain: true, relevant: [0] }],
    ]),
    deprecated: new Map([
      ["claim_dep_1", true],
      ["claim_keep_1", false],
    ]),
  };
}

const sampleEnv = `
OPENROUTER_API_KEY=sk-secret-do-not-leak
OPENROUTER_CHAT_MODEL=deepseek/deepseek-v4.1-flash-1214
OPENROUTER_EMBEDDING_MODEL=openai/text-embedding-3-small
OPENROUTER_RERANK_MODEL=mongodb/rerank-3-lite
OPENROUTER_DECISION_MODEL=typesafe/jev-1.16
KG_DIMENSIONS=4
KG_INDEX_DIMENSIONS=2
KG_RETRIEVAL_PLAN=dual
KG_RETRIEVAL_BUDGET=adaptive
KG_DENSE_CANDIDATES=320
KG_TIMEOUT_MS=12000
KG_EVIDENCE_TIMEOUT_MS=1500
`;

function mockFetcher() {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const fetcher = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({ url: String(url), body });
      const usage = { input_tokens: 20, output_tokens: 0, cost: 0.00002 };
      if (String(url).endsWith("/embeddings")) {
        const inputs = (body.input as string[]).flat();
        return Response.json({
          data: inputs.map((text, index) => {
            const match = text.includes("secret answer") || text.includes("secret memory") || text.includes("secret question");
            // Prefix (first 2 dims) agrees with full 4 dims for match vs decoy.
            const vec = match ? [1, 0, 1, 0] : [0, 1, 0, 1];
            const dims = typeof body.dimensions === "number" ? body.dimensions : 4;
            return { index, embedding: vec.slice(0, dims) };
          }),
          usage,
        });
      }
      if (String(url).endsWith("/rerank")) {
        const docs = body.documents as string[];
        return Response.json({
          model: body.model,
          results: docs.map((d, index) => ({
            index,
            relevance_score: d.includes("secret answer") || d.includes("secret memory") ? 0.99 : 0.05,
          })),
          usage,
        });
      }
      const questions = body.questions as Record<string, unknown>;
      const task = Object.keys(questions)[0]!;
      const state = String(body.state);
      const noul =
        task === "deprecate"
          ? state.includes("replacement")
            ? 0.92
            : 0.08
          : state.includes("unanswerable")
            ? 0.1
            : 0.91;
      return Response.json({ answers: { [task]: { type: "noul", noul } }, usage });
    },
    { preconnect: fetch.preconnect },
  );
  return { fetcher, requests };
}

test("loadEnvConfig resolves models, dimensions, timeouts and next targets without exposing apiKey in config", async () => {
  const { config, apiKey } = await loadEnvConfig(
    options([]),
    {},
    { readText: async () => sampleEnv },
  );
  expect(apiKey).toBe("sk-secret-do-not-leak");
  expect(JSON.stringify(config)).not.toContain("sk-secret-do-not-leak");
  expect(config.embeddingModel?.id).toBe("openai/text-embedding-3-small");
  expect(config.embeddingModel?.inShortlist).toBe(true);
  expect(config.rerankModel?.id).toBe("mongodb/rerank-3-lite");
  expect(config.decisionModel?.id).toBe("typesafe/jev-1.16");
  expect(config.requestedDimensions).toBe(4);
  expect(config.indexDimensions).toBe(2);
  expect(config.embeddingTimeoutMs).toBe(12000);
  expect(config.evidenceTimeoutMs).toBe(1500);
  expect(buildVariants(config, "pipeline")).toHaveLength(1);
  expect(buildVariants(config, "independent")).toHaveLength(3);
  expect(buildVariants(config, "both")).toHaveLength(4);

  const nextEnv =
    sampleEnv +
    "\nOPENROUTER_NEXT_EMBEDDING_MODEL=google/gemini-embedding-2\nKG_NEXT_DIMENSIONS=1024\nKG_NEXT_INDEX_DIMENSIONS=512\n";
  const nextLoaded = await loadEnvConfig(
    options(["--next"]),
    {},
    { readText: async () => nextEnv },
  );
  expect(nextLoaded.config.target).toBe("next");
  expect(nextLoaded.config.embeddingModel?.id).toBe("google/gemini-embedding-2");
  expect(nextLoaded.config.requestedDimensions).toBe(1024);
  expect(nextLoaded.config.indexDimensions).toBe(512);
});

test("loadEnvConfig supports custom non-shortlist models, single-model env and validation errors", async () => {
  const customEnv = "OPENROUTER_EMBEDDING_MODEL=acme/custom-embed-v1\nKG_DIMENSIONS=512\n";
  const { config } = await loadEnvConfig(
    options(["--native-dimensions"]),
    {},
    { readText: async () => customEnv },
  );
  expect(config.embeddingModel).toMatchObject({
    id: "acme/custom-embed-v1",
    usdPerMillionInput: null,
    inShortlist: false,
  });
  expect(config.requestedDimensions).toBeUndefined();
  expect(config.indexDimensions).toBe(256);
  expect(buildVariants(config, "both")).toHaveLength(1);

  await expect(
    loadEnvConfig(options(["--next"]), {}, { readText: async () => customEnv }),
  ).rejects.toThrow("No migration target");
  await expect(
    loadEnvConfig(options([]), {}, { readText: async () => "OPENROUTER_EMBEDDING_MODEL=\n" }),
  ).rejects.toThrow("No evidence models");
  await expect(
    loadEnvConfig(
      options([]),
      {},
      { readText: async () => "KG_DIMENSIONS=256\nKG_INDEX_DIMENSIONS=512\n" },
    ),
  ).rejects.toThrow("exceed KG_DIMENSIONS");
  expect(() => options(["--max-calls", "10"])).toThrow("Only live benchmarks");
});

test("dry-run produces forecast and offline baseline without network requests or API key", async () => {
  const result = await runEnvBenchmark(options(["--tier", "core"]), {
    overrides: {},
    readText: async () => sampleEnv.replace("sk-secret-do-not-leak", ""),
    load: async () => sampleWorkload(),
  });
  expect(result.mode).toBe("dry-run");
  if (result.mode !== "dry-run") return;
  expect(result.plan.calls).toBe(14);
  expect(result.markdown).toContain("# Environment Configuration Benchmark Forecast (Dry Run)");
  expect(result.markdown).toContain("openai/text-embedding-3-small");
  expect(result.markdown).toContain("mongodb/rerank-3-lite");
  expect(result.markdown).toContain("typesafe/jev-1.16");
  expect(result.markdown).not.toMatch(/secret|undefined|null/);
});

test("live run forwards env dimensions, computes prefix ranking, writes private JSON + Markdown report with zero secret/text leaks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kg-env-bench-"));
  const reportPath = join(dir, "env-report.md");
  try {
    const { fetcher, requests } = mockFetcher();
    const res = await runEnvBenchmark(
      options(["--tier", "core", "--live", "--max-calls", "14", "--report", reportPath]),
      {
        overrides: {},
        readText: async () => sampleEnv,
        load: async () => sampleWorkload(),
        fetcher,
        outDir: dir,
        now: () => new Date("2026-12-23T12:00:00.000Z"),
      },
    );
    expect(res.mode).toBe("live");
    if (res.mode !== "live") return;

    expect(res.report.sent).toBe(14);
    expect(res.report.halted).toBe(false);
    expect(res.report.results[0]!.complete).toBe(true);
    expect(res.report.results[0]!.dimensions).toBe(4);

    // Confirm configured KG_DIMENSIONS=4 was forwarded to OpenRouter embeddings endpoint.
    const embedCalls = requests.filter((r) => r.url.endsWith("/embeddings"));
    expect(embedCalls).toHaveLength(6);
    expect(embedCalls.every((r) => r.body.dimensions === 4)).toBe(true);

    const savedJson = await readFile(res.jsonPath, "utf8");
    const savedMd = await readFile(reportPath, "utf8");
    const savedJournal = await readFile(res.journalPath, "utf8");

    expect(savedMd).toContain("# Environment Configuration Benchmark Report");
    expect(savedMd).toContain("returned 4d");
    expect(savedMd).toContain("(dense only)");
    expect(savedMd).toContain("(prefix 2d)");
    expect(savedMd).toContain("(fused)");
    expect(savedMd).toContain("(final)");
    expect(savedMd).toContain("## Evidence sufficiency");
    expect(savedMd).toContain("## Relationship deprecation");
    expect(savedMd).toContain("## Per-case diagnostics");
    expect(savedMd).toContain("0/1");
    expect(savedMd).not.toMatch(/sk-secret-do-not-leak|secret question|secret answer|secret memory|secret prior|secret replacement|undefined/);
    expect(savedJson).not.toMatch(/sk-secret-do-not-leak|secret question|secret answer|secret memory|secret prior|secret replacement/);
    expect(savedJournal).not.toMatch(/sk-secret-do-not-leak|secret question|secret answer|secret memory|secret prior|secret replacement/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("live run respects calibrated decision thresholds when KG_DECISION_CALIBRATION_FILE is set", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kg-env-cal-"));
  try {
    const samples = Array.from({ length: 40 }, (_, i) => ({
      id: "s" + i,
      label: i < 20,
      probability: i < 20 ? 0.9 : 0.1,
    }));
    const calJson = JSON.stringify({
      model: "typesafe/jev-1.16",
      tasks: [{ task: "sufficient", dataset: "dev-cal", threshold: 0.75, samples }],
    });
    const { fetcher } = mockFetcher();
    const res = await runEnvBenchmark(options(["--tier", "core", "--live"]), {
      overrides: {},
      readText: async (path) =>
        path === "cal.json" ? calJson : sampleEnv + "\nKG_DECISION_CALIBRATION_FILE=cal.json\n",
      load: async () => sampleWorkload(),
      fetcher,
      outDir: dir,
      now: () => new Date("2026-12-23T12:00:01.000Z"),
    });
    expect(res.mode).toBe("live");
    if (res.mode !== "live") return;
    expect(res.markdown).toContain("sufficient=0.75 (dev-cal)");
    expect(res.markdown).toContain("(calibrated) | 0.75");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("live run rejects missing API key or insufficient --max-calls before sending requests", async () => {
  const { fetcher, requests } = mockFetcher();
  await expect(
    runEnvBenchmark(options(["--tier", "core", "--live", "--max-calls", "5"]), {
      overrides: {},
      readText: async () => sampleEnv,
      load: async () => sampleWorkload(),
      fetcher,
    }),
  ).rejects.toThrow("exceed --max-calls");
  await expect(
    runEnvBenchmark(options(["--tier", "core", "--live"]), {
      overrides: { OPENROUTER_API_KEY: "" },
      readText: async () => sampleEnv,
      load: async () => sampleWorkload(),
      fetcher,
    }),
  ).rejects.toThrow("Missing OPENROUTER_API_KEY");
  expect(requests).toHaveLength(0);
});
