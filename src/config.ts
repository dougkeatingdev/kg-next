import { parseEnv } from "node:util";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { scopeId } from "./contracts";
import { createInference, type ExtractionUsage } from "./inference";
import { createAligner } from "./alignment";
import { createAskModel } from "./ask-model";
import { createReranker } from "./reranker";
import { validateCalibration } from "./calibration";
import { createDecision } from "./decision";
import type { GraphConfig } from "./graph";

const settings = z.object({
  KG_GRAPH: z.string().default("main"),
  KG_ENDPOINT: z.string().default("surrealkv://data/graph"),
  KG_PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  KG_ADMIN_TOKEN: z.string().min(24).optional(),
  KG_READERS_FILE: z.string().min(1).optional(),
  KG_REMOVALS_FILE: z.string().min(1).optional(),
  KG_EMBED_SCOPES: z.string().default("public"),
  KG_ALIGNMENT_SCOPES: z.string().default(""),
  KG_DOCUMENT_SCOPES: z.string().default(""),
  KG_ASK_SCOPES: z.string().default(""),
  KG_CLOCK_ERROR_MS: z.coerce.number().int().nonnegative().default(100),
  OPENROUTER_API_KEY: z.string().trim().optional(),
  OPENROUTER_CHAT_MODEL: z.string().min(1).default("openai/gpt-4.1-mini"),
  OPENROUTER_EMBEDDING_MODEL: z.string().min(1).default("openai/text-embedding-3-small"),
  KG_DECISION_CALIBRATION_FILE: z.string().trim().min(1).optional(),
  OPENROUTER_DECISION_MODEL: z.string().trim().optional(),
  OPENROUTER_RERANK_MODEL: z.string().trim().optional(),
  KG_EVIDENCE_TIMEOUT_MS: z.coerce.number().int().min(100).max(120000).default(1500),
  OPENROUTER_NEXT_EMBEDDING_MODEL: z.string().trim().min(1).optional(),
  KG_NEXT_DIMENSIONS: z.coerce.number().int().min(1).max(8192).optional(),
  KG_NEXT_INDEX_DIMENSIONS: z.coerce.number().int().min(1).max(8192).optional(),
  KG_DIMENSIONS: z.coerce.number().int().min(1).max(8192).default(1024),
  KG_INDEX_DIMENSIONS: z.coerce.number().int().min(1).max(8192).optional(),
  KG_RETRIEVAL_PLAN: z.enum(["exact", "history", "dual"]).default("exact"),
  KG_RETRIEVAL_BUDGET: z.enum(["fixed", "adaptive"]).default("fixed"),
  KG_DENSE_CANDIDATES: z.coerce.number().int().min(1).max(1024).default(160),
  KG_TIMEOUT_MS: z.coerce.number().int().min(100).max(120000).default(15000),
});

export async function environment(extraction?: { request: typeof fetch; onUsage: ExtractionUsage }) {
  // Explicit dotenv loading also works for a standalone executable. The parent
  // process can override any setting, including an empty key to stay offline.
  const file = await readFile(".env", "utf8").catch((e) => {
    if (e.code === "ENOENT") return "";
    throw e;
  });
  const parsed = settings.safeParse({ ...parseEnv(file), ...process.env });
  if (!parsed.success)
    throw new Error("Invalid settings: " + parsed.error.issues.map((i) => i.path.join(".")).join(", "));
  const env = parsed.data;
  const dimensions = env.KG_DIMENSIONS;
  const embeddingModel = env.OPENROUTER_EMBEDDING_MODEL;
  const evidence =
    env.OPENROUTER_API_KEY && env.KG_ASK_SCOPES.trim()
      ? { apiKey: env.OPENROUTER_API_KEY, timeoutMs: env.KG_EVIDENCE_TIMEOUT_MS }
      : undefined;
  const graph: GraphConfig = {
    graph: env.KG_GRAPH,
    endpoint: env.KG_ENDPOINT,
    dimensions,
    indexDimensions: env.KG_INDEX_DIMENSIONS,
    plan: env.KG_RETRIEVAL_PLAN,
    budget: env.KG_RETRIEVAL_BUDGET,
    candidates: env.KG_DENSE_CANDIDATES,
    clockErrorMs: env.KG_CLOCK_ERROR_MS,
    removalsFile: env.KG_REMOVALS_FILE,
    model: JSON.stringify([embeddingModel, dimensions, "assertion-v1"]),
    extractionModel: env.OPENROUTER_CHAT_MODEL,
    reranker:
      evidence && env.OPENROUTER_RERANK_MODEL
        ? createReranker({ ...evidence, model: env.OPENROUTER_RERANK_MODEL })
        : undefined,
    calibration: env.KG_DECISION_CALIBRATION_FILE
      ? validateCalibration(
          JSON.parse(await readFile(env.KG_DECISION_CALIBRATION_FILE, "utf8")),
          env.OPENROUTER_DECISION_MODEL,
        )
      : undefined,
    decisionModel:
      evidence && env.OPENROUTER_DECISION_MODEL
        ? createDecision({ ...evidence, model: env.OPENROUTER_DECISION_MODEL })
        : undefined,
    askScopes: env.KG_ASK_SCOPES.split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => scopeId.parse(s)),
    askModel:
      env.OPENROUTER_API_KEY && env.KG_ASK_SCOPES.trim()
        ? createAskModel({
            apiKey: env.OPENROUTER_API_KEY,
            chatModel: env.OPENROUTER_CHAT_MODEL,
            timeoutMs: env.KG_TIMEOUT_MS,
          })
        : undefined,
    documentScopes: env.KG_DOCUMENT_SCOPES.split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => scopeId.parse(s)),
    alignmentScopes: env.KG_ALIGNMENT_SCOPES.split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => scopeId.parse(s)),
    aligner:
      env.OPENROUTER_API_KEY && env.KG_ALIGNMENT_SCOPES.trim()
        ? createAligner({
            apiKey: env.OPENROUTER_API_KEY,
            chatModel: env.OPENROUTER_CHAT_MODEL,
            timeoutMs: env.KG_TIMEOUT_MS,
          })
        : undefined,
    allowedScopes: env.KG_EMBED_SCOPES.split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => scopeId.parse(s)),
    inference: env.OPENROUTER_API_KEY
      ? createInference(
          {
            apiKey: env.OPENROUTER_API_KEY,
            chatModel: env.OPENROUTER_CHAT_MODEL,
            embeddingModel,
            dimensions,
            timeoutMs: env.KG_TIMEOUT_MS,
          },
          extraction?.request,
          extraction?.onUsage,
        )
      : undefined,
  };
  if (env.OPENROUTER_NEXT_EMBEDDING_MODEL || env.KG_NEXT_DIMENSIONS || env.KG_NEXT_INDEX_DIMENSIONS) {
    const nextModel = env.OPENROUTER_NEXT_EMBEDDING_MODEL ?? embeddingModel;
    const nextDimensions = env.KG_NEXT_DIMENSIONS ?? dimensions;
    const width =
      env.KG_NEXT_INDEX_DIMENSIONS ??
      Math.min(nextDimensions, env.KG_INDEX_DIMENSIONS ?? Math.min(dimensions, 256));
    if (width > nextDimensions) throw new Error("KG_NEXT_INDEX_DIMENSIONS exceeds the target dimensions");
    graph.migrationTarget = {
      model: JSON.stringify([nextModel, nextDimensions, "assertion-v1"]),
      dimensions: nextDimensions,
      indexDimensions: width,
      allowedScopes: graph.allowedScopes,
      inference: env.OPENROUTER_API_KEY
        ? createInference(
            {
              apiKey: env.OPENROUTER_API_KEY,
              chatModel: env.OPENROUTER_CHAT_MODEL,
              embeddingModel: nextModel,
              dimensions: nextDimensions,
              timeoutMs: env.KG_TIMEOUT_MS,
            },
            extraction?.request,
            extraction?.onUsage,
          )
        : undefined,
    };
  }
  return { graph, port: env.KG_PORT, admin: env.KG_ADMIN_TOKEN, readersFile: env.KG_READERS_FILE };
}

export async function localToken() {
  await mkdir("data", { recursive: true });
  const path = "data/admin-token";
  try {
    await writeFile(path, randomBytes(32).toString("base64url"), { mode: 0o600, flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const token = (await readFile(path, "utf8")).trim();
  if (token.length < 24) throw new Error("Invalid local admin token file");
  return token;
}
