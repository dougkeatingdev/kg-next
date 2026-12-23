import { randomUUID } from "node:crypto";
import type { RecordId, Surreal } from "surrealdb";
import { check } from "./contracts";
import { record } from "./database";
import { Embeddings, type VectorConfig } from "./embeddings";
import { projectionRefs, searchRef, SearchIndexes, surfaces } from "./indexes";
import { decode, type Head } from "./publication";
import { normalize } from "./search";
import { OPEN, type Version } from "./types";

export type MigrationTarget = VectorConfig & { indexDimensions?: number };
type Plan = {
  generation: string;
  model: string;
  dimensions: number;
  width: number;
  base: number;
  through: number;
  state: "building" | "active" | "abandoned";
};
type Snapshot = { h: Head & Partial<Plan>; plan?: Plan };
type Assertion = { id: RecordId; body: string; kt: number; domain: string };
type Job = {
  id: RecordId;
  assertion: RecordId;
  uid: string;
  rendering: string;
  domain: string;
  model: string;
  generation?: string;
  phase: string;
  attempts: number;
  embedding?: number[];
  kf: number;
  kt: number;
  pred: string;
  vf: number;
  vt: number;
};
type Projection = Pick<Job, "id" | "uid" | "kf" | "kt" | "pred" | "vf" | "vt"> & {
  job: RecordId;
  slot: string;
  subj: string;
  rendering?: string;
  state?: string;
  vec?: number[];
  fact?: string;
  obj?: string;
};

function byId<T extends { id: RecordId }>(rows: T[]) {
  return new Map(rows.map((row) => [String(row.id), row]));
}

const guard = `
  BEGIN TRANSACTION;
  LET $h = (SELECT * FROM ONLY kg_head:root);
  LET $p = (SELECT * FROM ONLY kg_migration:root);
  IF $h.fence != $owner OR $h.k != $revision OR $h.model != $source
    OR ($h.generation ?? '') != $active OR ($p.generation ?? '') != $previous
    OR ($p.state ?? '') != $state OR ($p.through ?? -1) != $through {
    THROW 'KG_STALE';
  };`;

export class Migration {
  constructor(
    private db: Surreal,
    private fence: number,
    private active: SearchIndexes,
    private current: VectorConfig,
    private target?: MigrationTarget,
  ) {}

  private async snapshot(): Promise<Snapshot> {
    const [h, plan] = await this.db.query<[Snapshot["h"], Plan | undefined]>(
      "SELECT * FROM ONLY kg_head:root; SELECT * FROM ONLY kg_migration:root;",
    );
    check(
      h.fence === this.fence &&
        h.model === this.current.model &&
        (h.generation ?? "") === this.active.generation &&
        (h.width ?? this.active.width) === this.active.width &&
        (h.dimensions ?? this.active.dimensions) === this.active.dimensions,
      "Stale migration publisher",
      409,
    );
    if (plan?.state === "building") {
      check(
        plan.generation &&
          plan.generation !== this.active.generation &&
          plan.base <= h.k &&
          plan.through <= h.k &&
          (plan.through === -1 || plan.through >= plan.base),
        "Invalid migration checkpoint",
        409,
      );
    }
    return { h, plan };
  }

  private async save({ h, plan }: Snapshot, next: Plan) {
    try {
      await this.db.query(
        guard +
          `
      UPSERT kg_migration:root CONTENT $next;
      ${
        next.state === "active"
          ? `UPDATE kg_head:root SET generation=$next.generation,
        model=$next.model, dimensions=$next.dimensions, width=$next.width;`
          : ""
      }
      COMMIT TRANSACTION;`,
        {
          owner: this.fence,
          revision: h.k,
          source: this.current.model,
          active: this.active.generation,
          previous: plan?.generation ?? "",
          state: plan?.state ?? "",
          through: plan?.through ?? -1,
          next: {
            generation: next.generation,
            model: next.model,
            dimensions: next.dimensions,
            width: next.width,
            base: next.base,
            through: next.through,
            state: next.state,
          },
        },
      );
    } catch (error) {
      if (/KG_STALE|transaction conflict|commit conflict|write conflict|can be retried/i.test(String(error)))
        check(false, "Migration checkpoint changed. Retry against the current head.", 409);
      throw error;
    }
  }

  private config(plan?: Plan) {
    check(this.target, "Migration target unavailable", 409);
    const {
      model,
      dimensions,
      indexDimensions: width = Math.min(this.target.dimensions, 256),
      inference,
    } = this.target;
    check(
      model.trim() &&
        Number.isSafeInteger(dimensions) &&
        Number.isSafeInteger(width) &&
        width > 0 &&
        width <= dimensions,
      "Invalid migration target",
    );
    if (plan)
      check(
        plan.model === model && plan.dimensions === dimensions && plan.width === width,
        "Migration target differs from checkpoint",
        409,
      );
    return {
      model,
      dimensions,
      indexDimensions: width,
      inference,
      allowedScopes: this.current.allowedScopes,
    };
  }

  async start() {
    const snap = await this.snapshot();
    const { plan, h } = snap;
    const {
      model,
      dimensions,
      indexDimensions: width,
    } = this.config(plan?.state === "building" ? plan : undefined);
    if (plan?.state === "building") return this.status();
    check(
      model !== h.model || dimensions !== this.active.dimensions || width !== this.active.width,
      "Migration target already active",
      409,
    );
    const generation = randomUUID();
    const [jobs, markers] = await this.db.query<[unknown[], unknown[]]>(
      "SELECT id FROM kg_search WHERE generation=$generation LIMIT 1; SELECT id FROM kg_surface WHERE generation=$generation LIMIT 1;",
      { generation },
    );
    check(
      !jobs.length &&
        !markers.length &&
        generation !== this.active.generation &&
        generation !== plan?.generation,
      "Generation collision",
      409,
    );
    await this.save(snap, {
      generation,
      model,
      dimensions,
      width,
      base: h.k,
      through: -1,
      state: "building",
    });
    return this.status();
  }

  async abort() {
    const snap = await this.snapshot();
    check(snap.plan?.state === "building", "No migration in progress", 409);
    await this.save(snap, { ...snap.plan, state: "abandoned" });
    return this.status();
  }

  private async *pages(until: number, after = -1): AsyncGenerator<Version[]> {
    let cursor: RecordId | undefined;
    for (;;) {
      const [rows]: [Assertion[]] = await this.db.query<[Assertion[]]>(
        `SELECT id,body,kt,domain FROM kg_assertion WHERE kf <= $until
         ${after < 0 ? "" : "AND (kf > $after OR (kt > $after AND kt <= $until))"}
         ${cursor ? "AND id > $cursor" : ""} ORDER BY id LIMIT 128`,
        { until, after, cursor },
      );
      const versions = rows
        .map((row) => {
          const v = decode(row);
          check(
            v.scope === row.domain && String(row.id) === String(record("assertion", v.id)),
            "Assertion coordinates disagree",
            409,
          );
          if (v.knownTo > until) v.knownTo = OPEN;
          return v;
        })
        .filter((v) => v.action !== "retract");
      if (versions.length) yield versions;
      if (rows.length < 128) return;
      cursor = rows.at(-1)!.id;
    }
  }

  // Reuse only exact full vectors, even when the active prefix was unindexable.
  private async reuse(indexes: SearchIndexes, limit: number) {
    const [pending] = await this.db.query<[Job[]]>(
      "SELECT * FROM kg_search WHERE generation=$generation AND phase='pending' AND domain IN $scopes ORDER BY uid LIMIT $limit",
      { generation: indexes.generation, scopes: this.current.allowedScopes, limit },
    );
    if (!pending.length) return 0;
    const [rows] = await this.db.query<[Job[]]>("SELECT * FROM $keys WHERE phase='ready' AND model=$model", {
      keys: pending.map((j) => searchRef(j.uid, this.active.generation)),
      model: this.current.model,
    });
    const active = byId(rows);
    const copies = pending.flatMap((job) => {
      const old = active.get(String(searchRef(job.uid, this.active.generation)));
      return old?.domain === job.domain &&
        old.rendering === job.rendering &&
        old.embedding?.length === indexes.dimensions
        ? [{ ...job, vector: old.embedding }]
        : [];
    });
    return copies.length ? indexes.complete(copies, this.current.model) : 0;
  }

  async step(limit: number) {
    check(Number.isSafeInteger(limit) && limit > 0, "Invalid migration batch size");
    const snap = await this.snapshot();
    const { plan, h } = snap;
    check(plan?.state === "building", "No migration in progress", 409);
    const target = this.config(plan);
    const indexes = await SearchIndexes.open(this.db, plan.dimensions, plan.width, plan.generation);
    // Persist only complete intervals. A crash can repeat any page safely.
    for (const until of [plan.base, h.k]) {
      if (plan.through >= until) continue;
      for await (const batch of this.pages(until, plan.through)) {
        for (const domain of new Set(batch.map((v) => v.scope))) await indexes.ensure(domain);
        await indexes.seed(batch, plan.model);
      }
      await this.save(snap, { ...plan, through: until });
      plan.through = until;
    }
    const latest = await this.snapshot();
    check(
      latest.plan?.state === "building" && latest.plan.generation === plan.generation,
      "Stale migration",
      409,
    );
    if (target.model === this.current.model && target.dimensions === this.current.dimensions)
      limit -= await this.reuse(indexes, limit);
    if (limit > 0) await new Embeddings(this.db, target, indexes).drain(limit);
    return this.status();
  }

  private async coverage(plan: Plan, head: number) {
    let total = 0,
      eligible = 0,
      completed = 0;
    let valid = true;
    const expected = new Map<string, { text: number; live: number; history: number }>();
    const { generation, model, width, dimensions } = plan;
    const [jobs, markers] = await this.db.query<
      [{ n: number }[], { domain: string; width: number; complete: boolean }[]]
    >(
      "SELECT count() AS n FROM kg_search WHERE generation=$generation GROUP ALL; SELECT domain,width,complete FROM kg_surface WHERE generation=$generation;",
      { generation },
    );
    const defined = new Set(markers.filter((m) => m.complete).map((m) => m.domain));
    for await (const page of this.pages(head)) {
      const refs = page
        .filter((v) => defined.has(v.scope))
        .map((v) => projectionRefs(v.scope, v.id, generation));
      const [batch, rows] = await this.db.query<[Job[], Projection[]]>(
        "SELECT * FROM $keys; SELECT * FROM $refs;",
        {
          keys: page.map((v) => searchRef(v.id, generation)),
          refs: refs.flatMap((r) => [r.lex, r.live, r.archive]),
        },
      );
      const lookup = byId(batch),
        projections = byId(rows);
      for (const v of page) {
        total++;
        const allowed = this.current.allowedScopes.includes(v.scope);
        if (allowed) eligible++;
        const counts = expected.get(v.scope) ?? { text: 0, live: 0, history: 0 };
        expected.set(v.scope, counts);
        counts.text++;
        const rid = searchRef(v.id, generation);
        const job = lookup.get(String(rid));
        const r = projectionRefs(v.scope, v.id, generation);
        const lex = projections.get(String(r.lex));
        const archive = projections.get(String(r.archive));
        const live = projections.get(String(r.live));
        const matches = (row?: Job | Projection) =>
          row &&
          row.uid === v.id &&
          row.kf === v.knownFrom &&
          row.kt === v.knownTo &&
          row.pred === v.predicate &&
          row.vf === v.from &&
          row.vt === v.to;
        const linked = (row?: Projection) =>
          matches(row) && row?.subj === v.subject && row.slot === v.slot && String(row.job) === String(rid);
        if (
          !job ||
          !matches(job) ||
          job.domain !== v.scope ||
          job.model !== model ||
          job.generation !== generation ||
          job.rendering !== v.text ||
          String(job.assertion) !== String(record("assertion", v.id)) ||
          !lex ||
          !linked(lex) ||
          lex.rendering !== v.text ||
          lex.fact !== v.fact ||
          lex.obj !== ("entity" in v.value ? v.value.entity : undefined)
        ) {
          valid = false;
          continue;
        }
        if (job.phase === "pending" && !allowed && lex.state === "pending" && !live && !archive) continue;
        const vector = job.embedding;
        if (
          job.phase !== "ready" ||
          !vector ||
          vector.length !== dimensions ||
          !vector.every(Number.isFinite) ||
          !vector.slice(0, width).some((n) => n !== 0) ||
          lex.state !== "ready"
        ) {
          valid = false;
          continue;
        }
        const prefix = normalize(vector.slice(0, width));
        const dense = (row?: Projection) =>
          linked(row) &&
          row?.vec?.length === width &&
          row.vec.every((n, i) => Math.abs(n - prefix[i]!) < 1e-6);
        if (!dense(archive) || (v.knownTo === OPEN ? !dense(live) : !!live)) {
          valid = false;
          continue;
        }
        counts.history++;
        if (v.knownTo === OPEN) counts.live++;
        if (allowed) completed++;
      }
    }
    // Individual checks detect holes, cardinalities additionally exclude stray records.
    valid &&= (jobs[0]?.n ?? 0) === total;
    for (const marker of markers) {
      if (!marker.complete || marker.width !== width) {
        valid = false;
        continue;
      }
      const tables = surfaces(marker.domain, generation);
      const counts = expected.get(marker.domain);
      for (const key of ["text", "live", "history"] as const) {
        const [rows] = await this.db.query<[{ n: number }[]]>(
          `SELECT count() AS n FROM ${tables[key]} GROUP ALL`,
        );
        valid &&= (rows[0]?.n ?? 0) === (counts?.[key] ?? 0);
      }
      expected.delete(marker.domain);
    }
    return {
      total,
      eligible,
      completed,
      pending: eligible - completed,
      ready:
        valid &&
        !expected.size &&
        plan.state === "building" &&
        plan.through === head &&
        completed === eligible,
    };
  }

  async status() {
    const { h, plan } = await this.snapshot();
    if (!plan)
      return {
        state: "idle" as const,
        head: h.k,
        generation: this.active.generation,
        model: h.model,
        dimensions: this.active.dimensions,
        width: this.active.width,
        base: h.k,
        through: h.k,
        total: 0,
        eligible: 0,
        completed: 0,
        pending: 0,
        ready: false,
      };
    const { generation, model, dimensions, width, base, through, state } = plan;
    return {
      generation,
      model,
      dimensions,
      width,
      base,
      through,
      state,
      head: h.k,
      ...(await this.coverage(plan, h.k)),
    };
  }

  async activate() {
    const snap = await this.snapshot();
    const { plan, h } = snap;
    check(plan?.state === "building", "No migration in progress", 409);
    const target = this.config(plan);
    check(plan.through === h.k, "Migration has not caught up", 409);
    check((await this.coverage(plan, h.k)).ready, "Migration coverage incomplete", 409);
    const indexes = await SearchIndexes.open(this.db, plan.dimensions, plan.width, plan.generation);
    await this.save(snap, { ...plan, state: "active" });
    return { indexes, target };
  }
}
