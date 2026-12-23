import { readFile } from "node:fs/promises";
import catalog from "../../benchmarks/model-catalog.json";
import { decisionPrompts } from "../../src/decision";
import type { Workload } from "./corpus";
import { bm25, depth } from "./ranking";

export const families = ["embedding", "decision", "rerank"] as const;
export type Family = (typeof families)[number];
export type Model = { family: Family; id: string; usdPerMillionInput: number | null };
export type Variant = Partial<Record<Family, Model>>;

export function shortlist(markdown: string) {
  const models: Model[] = [];
  const headings: Record<string, Family> = {
    "# Embedding": "embedding",
    "# Decisions": "decision",
    "# Rerank": "rerank",
  };
  let family: Family | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith("# ")) family = headings[line.trim()];
    const id = line.match(/^\|\s*\**`([^`]+)`/)?.[1];
    if (!id) continue;
    if (!family || !/^[a-z0-9.-]+\/[a-zA-Z0-9_.:-]+$/.test(id) || models.some((m) => m.id === id))
      throw new Error("Invalid shortlist");
    const price = catalog.models.find((m) => m.family === family && m.id === id);
    models.push({ family, id, usdPerMillionInput: price?.usdPerMillionInput ?? null });
  }
  if (!families.every((f) => models.some((m) => m.family === f))) throw new Error("Incomplete shortlist");
  return models;
}
export async function selection(ids?: string, pipeline = false) {
  const listed = shortlist(await readFile("EVAL_SHORTLISTS.md", "utf8"));
  const models = ids
    ? ids.split(",").map((id) => {
        const m = listed.find((m) => m.id === id.trim());
        if (!m) throw new Error("Unknown shortlist ID");
        return m;
      })
    : listed;
  if (new Set(models.map((m) => m.id)).size !== models.length) throw new Error("Duplicate model");
  if (pipeline) {
    if (new Set(models.map((m) => m.family)).size !== models.length || models.length < 2)
      throw new Error("Select two or three models, one per family");
    return [Object.fromEntries(models.map((m) => [m.family, m])) as Variant];
  }
  return models.map((m) => ({ [m.family]: m }) as Variant);
}

function estimate(model: Model, work: Workload, repeat: number) {
  const tokens = (...inputs: string[]) => Math.ceil(inputs.reduce((n, s) => n + s.length, 0) / 4);
  const decision = (task: keyof typeof decisionPrompts, question: string, evidence: string[]) =>
    tokens(decisionPrompts[task], JSON.stringify({ question, evidence }));
  let indexTokens = 0,
    queryTokens = 0,
    updateTokens = 0;
  for (const row of work.qa) {
    const { question, documents } = row;
    if (model.family === "embedding") {
      indexTokens += tokens(...documents);
      queryTokens += tokens(question);
    } else if (model.family === "rerank") {
      queryTokens += tokens(question, ...documents);
    } else {
      queryTokens += decision(
        "sufficient",
        question,
        bm25(row)
          .slice(0, depth)
          .map((i) => documents[i]!),
      );
    }
  }
  if (model.family === "decision") {
    for (const row of work.updates) updateTokens += decision("deprecate", row.question, [row.passage]);
  }
  const calls =
    work.qa.length * (repeat + Number(model.family === "embedding")) +
    (model.family === "decision" ? work.updates.length * repeat : 0);
  const approxTokens = indexTokens + repeat * (queryTokens + updateTokens);
  const estimatedInputUsd =
    model.usdPerMillionInput === null ? null : (approxTokens * model.usdPerMillionInput) / 1e6;
  return { ...model, calls, indexTokens, queryTokens, updateTokens, approxTokens, estimatedInputUsd };
}

export function forecast(variants: Variant[], work: Workload, repeat = 1) {
  const models = variants.flatMap((v) => Object.values(v).map((model) => estimate(model, work, repeat)));
  return {
    catalogDate: catalog.checked,
    qa: work.qa.length,
    sections: work.qa.reduce((n, q) => n + q.documents.length, 0),
    priorClaims: work.updates.length,
    repeat,
    models,
    calls: models.reduce((n, m) => n + m.calls, 0),
    estimatedInputUsd: models.some((m) => m.estimatedInputUsd === null)
      ? null
      : models.reduce((n, m) => n + m.estimatedInputUsd!, 0),
  };
}
