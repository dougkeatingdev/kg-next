import type { Surreal } from "surrealdb";
import type { Inference, Segment } from "./types";
import { normalize } from "./search";

import { check } from "./contracts";
import { searchRef, type SearchIndexes } from "./indexes";

type Job = { uid: string; rendering: string; domain: string; kt: number; attempts: number };
export type VectorConfig = {
  model: string;
  dimensions: number;
  inference?: Inference;
  allowedScopes: string[];
};

/** One worker per graph. The same record holds the outbox item and its result.
 * A crash leaves a pending item. A concurrent close changes kt on that very row.
 * Retrying a closed item can populate history but cannot make it current. */
export class Embeddings {
  private active?: Promise<number>;
  constructor(
    private db: Surreal,
    private config: VectorConfig,
    private indexes: SearchIndexes,
  ) {}
  drain(limit = 16) {
    if (!this.active)
      this.active = this.work(limit).finally(() => {
        this.active = undefined;
      });
    return this.active;
  }
  private async work(limit: number) {
    const { inference, model, dimensions, allowedScopes } = this.config;
    if (!inference || !allowedScopes.length) return 0;
    const [items] = await this.db.query<[Job[]]>(
      `
      SELECT uid, rendering, domain, kt, attempts, retryAt FROM kg_search
        WHERE generation = $generation AND phase = 'pending' AND retryAt <= $now AND model = $model AND domain IN $allowedScopes
        ORDER BY retryAt, uid LIMIT $limit`,
      { generation: this.indexes.generation || undefined, now: Date.now(), model, allowedScopes, limit },
    );
    let written = 0;
    // Never mix domains within a provider batch.
    for (const domain of new Set(items.map((i) => i.domain))) {
      const jobs = items.filter((i) => i.domain === domain);
      let vectors: number[][] | undefined;
      try {
        const positions = new Map<string, number>();
        for (const { rendering } of jobs) {
          if (!positions.has(rendering)) positions.set(rendering, positions.size);
        }
        const output = await inference.embed([...positions.keys()]);
        check(
          output.length === positions.size && output.every((v) => v.length === dimensions),
          "Bad embedding shape",
        );
        const unique = output.map(normalize);
        vectors = jobs.map(({ rendering }) => unique[positions.get(rendering)!]!);
      } catch {
        /* Retry without persisting provider error bodies or source text in logs. */
      }
      if (vectors) {
        written += await this.indexes.complete(
          jobs.map((job, i) => ({ ...job, vector: vectors![i]! })),
          model,
        );
        continue;
      }
      for (const job of jobs) {
        const retryAt = Date.now() + Math.min(300_000, 1000 * 2 ** Math.min(job.attempts, 9));
        await this.db.query(
          `
          UPDATE $rid SET attempts += 1, retryAt = $retryAt WHERE generation = $generation AND phase = 'pending' AND model = $model
            AND kt = $kt AND rendering = $rendering AND domain = $domain AND attempts = $attempts
            RETURN uid`,
          {
            ...job,
            rid: searchRef(job.uid, this.indexes.generation),
            generation: this.indexes.generation || undefined,
            model,
            retryAt,
          },
        );
      }
    }
    return written;
  }

  async encodeQuery(query: string) {
    const { inference, dimensions } = this.config;
    if (!inference) return;
    try {
      const [v] = await inference.embed([query], "query");
      if (v?.length === dimensions) return normalize(v);
    } catch {
      /* A lexical query can still succeed. */
    }
  }
  async forQuery(segments: Segment[], strict: boolean, encode: () => Promise<number[] | undefined>) {
    const { model, dimensions } = this.config;
    const ids = [...new Set(segments.map((s) => s.version.id))];
    const vectors = new Map<string, number[]>();
    for (let i = 0; i < ids.length; i += 256) {
      const [rows] = await this.db.query<[{ uid: string; embedding: number[] }[]]>(
        "SELECT uid, embedding FROM $keys WHERE generation = $generation AND phase = 'ready' AND model = $model",
        {
          generation: this.indexes.generation || undefined,
          keys: ids.slice(i, i + 256).map((id) => searchRef(id, this.indexes.generation)),
          model,
        },
      );
      for (const row of rows) if (row.embedding?.length === dimensions) vectors.set(row.uid, row.embedding);
    }
    const coverage = vectors.size === ids.length ? "complete" : vectors.size ? "partial" : "none";
    check(!strict || coverage === "complete", "Embedding coverage incomplete for this view", 503);
    const queryVector = vectors.size ? await encode() : undefined;
    check(!strict || !ids.length || queryVector, "Query encoder unavailable", 503);
    return { vectors, queryVector, coverage };
  }
}
