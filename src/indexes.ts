import { RecordId, type Surreal } from "surrealdb";
import { check, digest } from "./contracts";
import { record } from "./database";
import { normalize } from "./search";
import { OPEN, type Version } from "./types";

// Only hashes of domain names ever become SQL identifiers. Separate tables
// isolate document frequencies, vector neighbourhoods and top-k budgets.
function markerKey(domain: string, generation: string) {
  return digest(generation ? [generation, domain] : domain);
}
export function searchRef(uid: string, generation = "") {
  return record("search", generation ? digest([generation, uid]) : uid);
}
export function surfaces(domain: string, generation = "") {
  const key = markerKey(domain, generation).slice(0, 32);
  return { text: "kg_text_" + key, live: "kg_live_" + key, history: "kg_history_" + key };
}

export function projectionRefs(domain: string, uid: string, generation = "") {
  const t = surfaces(domain, generation);
  return {
    lex: new RecordId(t.text, uid),
    live: new RecordId(t.live, uid),
    archive: new RecordId(t.history, uid),
  };
}

function coordinates(v: Version, generation: string) {
  return {
    uid: v.id,
    slot: v.slot,
    subj: v.subject,
    pred: v.predicate,
    vf: v.from,
    vt: v.to,
    kf: v.knownFrom,
    kt: v.knownTo,
    job: searchRef(v.id, generation),
  };
}
export function lexicalRow(v: Version, generation = "") {
  return {
    ...coordinates(v, generation),
    fact: v.fact,
    obj: "entity" in v.value ? v.value.entity : undefined,
    rendering: v.text,
    state: "pending",
  };
}

export function searchEntry(v: Version, model: string, generation: string) {
  const text = lexicalRow(v, generation);
  const job = {
    domain: v.scope,
    pred: v.predicate,
    vf: v.from,
    vt: v.to,
    kf: v.knownFrom,
    kt: v.knownTo,
    assertion: record("assertion", v.id),
    uid: v.id,
    rendering: v.text,
    model,
    generation: generation || undefined,
    phase: "pending",
    attempts: 0,
    retryAt: 0,
  };
  return { ...projectionRefs(v.scope, v.id, generation), search: text.job, text, job };
}

function ddl(domain: string, width: number, generation: string) {
  const names = surfaces(domain, generation);
  return Object.entries(names)
    .map(([kind, table]) => {
      const lexical = kind === "text";
      const fields = {
        uid: "string",
        slot: "string",
        subj: "string",
        pred: "string",
        vf: "int",
        vt: "int",
        kf: "int",
        kt: "int",
        job: "record<kg_search>",
        ...(lexical
          ? { rendering: "string", state: "string", fact: "string", obj: "option<string>" }
          : { vec: "array<float>" }),
      };
      const scalar = [
        "subj",
        "pred",
        "vf",
        "vt",
        "kf",
        "kt",
        ...(lexical ? ["uid", "fact", "obj", "state"] : []),
      ];
      const index = lexical
        ? "rendering FULLTEXT ANALYZER kg_words BM25"
        : `vec ${kind === "live" ? "HNSW" : "DISKANN"} DIMENSION ${width} DIST COSINE TYPE F32`;
      return `DEFINE TABLE IF NOT EXISTS ${table} TYPE NORMAL SCHEMAFULL PERMISSIONS NONE;
      ${Object.entries(fields)
        .map(([name, type]) => `DEFINE FIELD IF NOT EXISTS ${name} ON ${table} TYPE ${type};`)
        .join("\n")}
      ${scalar.map((name) => `DEFINE INDEX IF NOT EXISTS by_${name} ON ${table} FIELDS ${name};`).join("\n")}
      DEFINE INDEX IF NOT EXISTS ranked ON ${table} FIELDS ${index};`;
    })
    .join("\n");
}

type Marker = { domain: string; width: number; complete: boolean };
type Legacy = { id: RecordId; kt: number; body: string; embedding?: number[]; phase: string };
type VectorInput = {
  uid: string;
  domain: string;
  kt: number;
  attempts: number;
  rendering: string;
  vector: number[];
};

const insertVectors = `
  IF $entry.dense != NONE {
    UPSERT $entry.archive CONTENT $entry.dense;
    IF $entry.dense.kt = $open { UPSERT $entry.live CONTENT $entry.dense; };
  };`;

export class SearchIndexes {
  private domains = new Set<string>();
  private constructor(
    private db: Surreal,
    readonly width: number,
    readonly dimensions: number,
    readonly generation: string,
  ) {}
  static async open(db: Surreal, dimensions: number, width = Math.min(dimensions, 256), generation = "") {
    check(Number.isInteger(width) && width > 0 && width <= dimensions, "Invalid index dimensions");
    const indexes = new SearchIndexes(db, width, dimensions, generation);
    const params = { generation: generation || undefined };
    const [saved] = await db.query<[Marker[]]>(
      "SELECT domain, width, complete FROM kg_surface WHERE generation = $generation",
      params,
    );
    for (const m of saved) {
      check(
        m.width === width,
        "Index width differs from this graph. Use the original width or a new graph.",
        409,
      );
      if (m.complete) indexes.domains.add(m.domain);
    }
    // A graph created by the exact-only release has no projection markers.
    const [legacy] = await db.query<[{ domain: string }[]]>(
      "SELECT domain FROM kg_search WHERE generation = $generation GROUP BY domain",
      params,
    );
    for (const domain of new Set([...legacy, ...saved].map((r) => r.domain))) await indexes.ensure(domain);
    return indexes;
  }
  has(domain: string) {
    return this.domains.has(domain);
  }
  private prefix(vector: number[]) {
    check(vector.length === this.dimensions, "Stored vector shape mismatch", 409);
    const prefix = vector.slice(0, this.width);
    return prefix.some((v) => v !== 0) ? normalize(prefix) : undefined;
  }

  // Called by the single publisher before a domain's first transaction.
  // A crash before the complete marker results in an idempotent backfill.
  async ensure(domain: string) {
    if (this.domains.has(domain)) return;
    const { generation } = this;
    const marker = record("surface", markerKey(domain, generation));
    // Persist the width before any DDL. A crash partway through creation
    // must not allow a retry to mix indexes with two different widths.
    await this.db.query(
      "UPSERT $marker SET domain = $domain, width = $width, generation = $generation, complete = false",
      {
        marker,
        generation: generation || undefined,
        domain,
        width: this.width,
      },
    );
    await this.db.query(ddl(domain, this.width, generation));
    let cursor: RecordId | undefined;
    for (;;) {
      const [page] = await this.db.query<[Legacy[]]>(
        `SELECT id, kt, assertion.body AS body, embedding, phase FROM kg_search
        WHERE generation = $generation AND domain = $domain ${cursor ? "AND id > $cursor" : ""} ORDER BY id LIMIT 128`,
        { domain, cursor, generation: generation || undefined },
      );
      if (!page.length) break;
      const batch = page.map((row) => {
        const v: Version = { ...JSON.parse(row.body), knownTo: row.kt };
        const text = lexicalRow(v, generation);
        const vec = row.phase === "ready" && row.embedding ? this.prefix(row.embedding) : undefined;
        if (row.phase === "ready" && row.embedding) text.state = vec ? "ready" : "zero";
        return {
          ...projectionRefs(domain, v.id, generation),
          text,
          dense: vec ? { ...coordinates(v, generation), vec } : undefined,
        };
      });
      await this.db.query(
        `BEGIN TRANSACTION;
        FOR $entry IN $batch {
          UPSERT $entry.lex CONTENT $entry.text;
          ${insertVectors}
        };
        COMMIT TRANSACTION;`,
        { batch, open: OPEN },
      );
      if (page.length < 128) break;
      cursor = page.at(-1)!.id;
    }
    await this.db.query("UPDATE $marker SET complete = true", { marker });
    this.domains.add(domain);
  }

  // Replay a page without disturbing completed vectors or retry schedules.
  async seed(versions: Version[], model: string) {
    const batch = versions
      .filter((v) => v.action !== "retract")
      .map((v) => {
        check(this.has(v.scope), "Search domain has not been initialized", 409);
        return searchEntry(v, model, this.generation);
      });
    if (!batch.length) return;
    await this.db.query(
      `
      BEGIN TRANSACTION;
      FOR $entry IN $batch {
        LET $prior = (SELECT kt FROM $entry.search);
        IF array::len($prior) = 0 {
          CREATE $entry.search CONTENT $entry.job;
          CREATE $entry.lex CONTENT $entry.text;
        } ELSE IF $entry.job.kt < $prior[0].kt {
          UPDATE $entry.search SET kt = $entry.job.kt;
          UPDATE $entry.lex SET kt = $entry.job.kt;
          UPDATE $entry.archive SET kt = $entry.job.kt;
          DELETE $entry.live;
        };
      };
      COMMIT TRANSACTION;`,
      { batch },
    );
  }

  // Finish the durable job and create both search entries in one transaction.
  // kg_search is the write-conflict guard shared with publication and erasure.
  async complete(jobs: VectorInput[], model: string) {
    const batch = jobs.map((job) => ({
      ...job,
      ...projectionRefs(job.domain, job.uid, this.generation),
      rid: searchRef(job.uid, this.generation),
      vec: this.prefix(job.vector),
    }));
    const [, , result] = await this.db.query<[undefined, undefined, { uid: string }[], undefined]>(
      `
      BEGIN TRANSACTION;
      FOR $item IN $batch {
        LET $changed = (UPDATE $item.rid SET embedding = $item.vector, phase = 'ready'
          WHERE generation = $generation AND phase = 'pending' AND model = $model AND domain = $item.domain
            AND kt = $item.kt AND attempts = $item.attempts AND rendering = $item.rendering RETURN uid);
        IF array::len($changed) = 1 {
          LET $row = (SELECT * FROM ONLY $item.lex);
          IF $row.kt != $item.kt OR $row.uid != $item.uid { THROW 'KG_ELIGIBILITY_MISMATCH'; };
          UPDATE $item.lex SET state = IF $item.vec = NONE { 'zero' } ELSE { 'ready' };
          IF $item.vec != NONE {
            LET $dense = {uid:$row.uid,slot:$row.slot,subj:$row.subj,pred:$row.pred,
              vf:$row.vf,vt:$row.vt,kf:$row.kf,kt:$row.kt,job:$row.job,vec:$item.vec};
            CREATE $item.archive CONTENT $dense;
            IF $item.kt = $open { CREATE $item.live CONTENT $dense; };
          };
        };
      };
      SELECT uid,kt FROM $keys WHERE generation = $generation AND phase = 'ready';
      COMMIT TRANSACTION;`,
      { batch, model, generation: this.generation || undefined, keys: batch.map((j) => j.rid), open: OPEN },
    );
    return result.length;
  }

  /** Wait for queued index compaction before measuring a warmed graph. Reads
   * normally see the engine's pending entries without this diagnostic barrier. */
  async sync(timeoutMs = 60_000) {
    const sql = [...this.domains]
      .flatMap((scope) => {
        const t = surfaces(scope, this.generation);
        return [t.live, t.history].map((table) => `INFO FOR INDEX ranked ON ${table};`);
      })
      .join("\n");
    if (!sql) return;
    const until = performance.now() + timeoutMs;
    do {
      const states =
        await this.db.query<
          Array<{ building: { status: string; compacting: boolean; queued: boolean; pending: number } }>
        >(sql);
      if (states.every(({ building: b }) => b.status === "ready" && !b.compacting && !b.queued && !b.pending))
        return;
      await Bun.sleep(50);
    } while (performance.now() < until);
    throw new Error("Timed out waiting for native vector index compaction");
  }
}
