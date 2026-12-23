import { z } from "zod";
import { Migration, type MigrationTarget } from "./migration";
import type { Surreal } from "surrealdb";
import {
  alignSchema,
  discoverSchema,
  evaluationSchema,
  exploreSchema,
  monitorSchema,
  check,
  diffSchema,
  digest,
  Fault,
  interval,
  pathSchema,
  publishSchema,
  querySchema,
  resolveEntitySchema,
  releaseSchema,
  replaySchema,
  rollbackSchema,
  vocabulary,
  schemaViewRequest,
  type View,
} from "./contracts";
import { openDatabase, record } from "./database";
import { Embeddings, type VectorConfig } from "./embeddings";
import { claimPublisher, decode, head, Publisher, readCatalog } from "./publication";
import { traverse, rank, type Path } from "./search";
import { readFrontier, expandHits, shortest, type ExpansionOptions } from "./expansion";
import {
  identityCommand,
  identityView,
  loadIdentities,
  resolveCandidates,
  members,
  project,
  chainProof,
  bindingReviews,
} from "./identity";
import { inversePredicate, typeExpansion } from "./ontology";
import { identityWindows } from "./identity-view";
import { changesBetween, resolveVisible } from "./timeline";
import { reconcileRemovals } from "./removal";
import { SearchIndexes } from "./indexes";
import { indexedQuery, type Plan, type Retrieval } from "./retrieval";
import type { Budget } from "./budget";
import type { Segment } from "./types";
import {
  analyze,
  candidateMapping,
  explore,
  groupTerms,
  clusterTerms,
  labelsFor,
  monitor,
  proposals,
  termFor,
} from "./discovery";
import { suggest, semanticSuggestions, type createAligner } from "./alignment";
import { crosswalkSchema } from "./crosswalk-schema";
import { planCrosswalk } from "./crosswalk";
import { audits } from "./governance";
import { Documents } from "./ingestion";
import type { AskModel } from "./ask-contracts";
import type { Calibration } from "./calibration";
import type { createDecision } from "./decision";
import type { createReranker } from "./reranker";
import { runAsk, type AskAccess } from "./ask";

export type GraphConfig = VectorConfig & {
  graph: string;
  endpoint: string;
  clockErrorMs?: number;
  removalsFile?: string;
  indexDimensions?: number;
  migrationTarget?: MigrationTarget;
  plan?: Plan;
  candidates?: number;
  budget?: Budget;
  aligner?: ReturnType<typeof createAligner>;
  alignmentScopes?: string[];
  documentScopes?: string[];
  extractionModel?: string;
  askScopes?: string[];
  askModel?: AskModel;
  calibration?: Calibration;
  decisionModel?: ReturnType<typeof createDecision>;
  reranker?: ReturnType<typeof createReranker>;
};
type Slice = Omit<View, "throughout">;
const MAX_ROWS = 25_000;
type Membership = { entity: string; type: string; from: number; to: number };
const eligible = "domain IN $scopes AND kf <= $k AND kt > $k AND vf < $to AND vt > $from";

export class Graph {
  private search: {
    config: GraphConfig;
    indexes: SearchIndexes;
    embeddings: Embeddings;
    publisher: Publisher;
  };
  private migrationQueue = Promise.resolve();
  private documents: Documents;
  private constructor(
    readonly db: Surreal,
    config: GraphConfig,
    private fence: number,
    private blocked: Set<string>,
    indexes: SearchIndexes,
  ) {
    this.documents = new Documents(db, config, blocked, fence, async (scope, k, at, v) => {
      const result = await this.query(
        { subject: v.subject, predicate: v.predicate, k, at, limit: 500, semantic: "off" },
        [scope],
      );
      return (
        !result.historicalGap &&
        result.hits.some((hit) => hit.segments.some((s) => !s.disputed && s.version.id === v.id))
      );
    });
    this.search = this.services(config, indexes);
  }

  get config() {
    return this.search.config;
  }
  get embeddings() {
    return this.search.embeddings;
  }
  get indexes() {
    return this.search.indexes;
  }
  private get publisher() {
    return this.search.publisher;
  }

  private services(config: GraphConfig, indexes: SearchIndexes) {
    return {
      config,
      indexes,
      embeddings: new Embeddings(this.db, config, indexes),
      publisher: new Publisher(
        this.db,
        config.graph,
        config.model,
        this.fence,
        config.clockErrorMs ?? 100,
        indexes,
        this.blocked,
      ),
    };
  }

  migrate(input: unknown) {
    const task = this.migrationQueue.then(async () => {
      const { action, limit } = z
        .strictObject({
          action: z.enum(["status", "start", "step", "activate", "abort"]),
          limit: z.number().int().min(1).max(128).default(16),
        })
        .parse(input);
      const manager = new Migration(
        this.db,
        this.fence,
        this.indexes,
        this.config,
        this.config.migrationTarget,
      );
      if (action === "step") return manager.step(limit);
      if (action !== "activate") return manager[action]();
      const { indexes, target } = await manager.activate();
      this.search = this.services({ ...this.config, ...target }, indexes);
      return new Migration(this.db, this.fence, indexes, this.config).status();
    });
    this.migrationQueue = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  static async open(config: GraphConfig) {
    const db = await openDatabase(config.graph, config.endpoint);
    try {
      const saved = await head(db);
      if (saved?.generation) {
        const selected = [config, config.migrationTarget].find(
          (c) =>
            c &&
            c.model === saved.model &&
            c.dimensions === saved.dimensions &&
            (c.indexDimensions ?? Math.min(c.dimensions, 256)) === saved.width,
        );
        check(
          selected,
          "Embedding configuration differs from this graph. Configure the active generation.",
          409,
        );
        config = {
          ...config,
          model: selected.model,
          dimensions: selected.dimensions,
          indexDimensions: selected.indexDimensions,
          inference: selected.inference,
        };
      }
      const fence = await claimPublisher(db, config.model);
      const claimed = await head(db);
      check(claimed.fence === fence && claimed.generation === saved?.generation, "Stale publisher", 409);
      // First observation after an interrupted acknowledgement is an upper bound.
      const [missing] = await db.query<[{ k: number }[]]>(
        "SELECT k FROM kg_ledger WHERE !record::exists(type::record('kg_confirmed', k))",
      );
      for (const { k } of missing) {
        await db.query("CREATE type::record('kg_confirmed', $k) SET latest = $now", {
          k,
          now: Date.now() + (config.clockErrorMs ?? 100),
        });
      }
      const blocked = await reconcileRemovals(db, config.graph, config.removalsFile);
      const indexes = await SearchIndexes.open(
        db,
        config.dimensions,
        config.indexDimensions,
        claimed.generation,
      );
      return new Graph(db, config, fence, blocked, indexes);
    } catch (error) {
      await db.close();
      throw error;
    }
  }
  close() {
    return this.db.close();
  }
  async catalog(k?: number) {
    const h = await head(this.db);
    check(k === undefined || (Number.isSafeInteger(k) && k >= 0 && k <= h.k), "Unknown revision", 404);
    return { graph: this.config.graph, k: k ?? h.k, release: await readCatalog(this.db, k ?? h.k) };
  }
  release(input: unknown) {
    return this.publisher.publish(releaseSchema.parse(input));
  }
  publish(input: unknown) {
    return this.publisher.publish(publishSchema.parse(input));
  }
  async identify(input: unknown, scopes: string[]) {
    return this.publisher.publish(identityCommand(input, scopes));
  }

  ask(input: unknown, scopes: string[], access?: AskAccess) {
    // Pin after the knowledge revision is resolved. All nested retrievals use
    // that revision and one immutable set of search services.
    const reader: Graph = Object.create(this);
    return runAsk(
      reader,
      input,
      scopes,
      async (q) => {
        const { meta, catalog } = await this.bind(q, scopes, false);
        reader.search = this.search;
        return { meta, catalog };
      },
      access,
    );
  }

  async schemaView(input: unknown, scopes: string[], admin = false) {
    const { entities, ...q } = schemaViewRequest.parse(input);
    const { meta, catalog } = await this.bind({ ...q, conservative: false, limit: 1 }, scopes, false);
    const memberships: Membership[] = [];
    const requested = new Set(entities);
    const expandTypes = typeExpansion(catalog);
    if (requested.size) {
      const rows = await loadIdentities(this.db, scopes, meta, true);
      // Coalesce adjacent slices so unrelated identity events reveal no boundaries.
      const last = new Map<string, Membership>();
      for (const window of identityWindows(rows, meta.from, meta.to)) {
        for (const link of window.links) {
          if (link.predicate !== "@identity/type" || !("scalar" in link.value)) continue;
          const entity = window.canonical(link.subject);
          if (!requested.has(entity) || typeof link.value.scalar !== "string") continue;
          for (const type of expandTypes(link.value.scalar)) {
            const key = JSON.stringify([entity, type]);
            const prior = last.get(key);
            if (prior && prior.to >= window.from) prior.to = window.to;
            else {
              check(memberships.length < 500_000, "Narrow the membership interval", 413);
              const membership = { entity, type, from: window.from, to: window.to };
              memberships.push(membership);
              last.set(key, membership);
            }
          }
        }
      }
    }
    return admin
      ? { memberships, catalog: { mode: catalog.mode, predicates: catalog.predicates, types: catalog.types } }
      : { memberships };
  }

  async resolveEntity(input: unknown, scopes: string[]) {
    const q = resolveEntitySchema.parse(input);
    const bound = await this.bind(q, scopes, Boolean(q.neighbor));
    const { meta } = bound;
    const rows = await loadIdentities(this.db, scopes, meta, true);
    const slices = identityWindows(rows, meta.from, meta.to);
    const neighbor = q.neighbor && bound.orient(q.neighbor);
    if (!neighbor)
      return { ...meta, windows: slices.map((w) => resolveCandidates(w, q, undefined, bound.catalog)) };
    const { segments } = await this.view({ ...q, predicate: neighbor.predicate }, scopes, bound);
    check(segments.length * slices.length <= 500_000, "Narrow the neighbor evidence interval", 413);
    const windows = [];
    let work = 0;
    for (const w of slices) {
      const target = w.canonical(neighbor.entity);
      const edges = segments.flatMap((s) => {
        const v = s.version;
        if (s.from >= w.to || s.to <= w.from || s.disputed || v.negative || !("entity" in v.value)) return [];
        const [entity, other] =
          neighbor.direction === "out" ? [v.subject, v.value.entity] : [v.value.entity, v.subject];
        return other === target ? [{ entity, s }] : [];
      });
      const times = [
        ...new Set([
          w.from,
          w.to,
          ...edges.flatMap(({ s }) => [Math.max(w.from, s.from), Math.min(w.to, s.to)]),
        ]),
      ].sort((a, b) => a - b);
      work += (edges.length + w.links.length) * (times.length - 1);
      check(work <= 500_000 && windows.length + times.length - 1 <= 1024, "Too many neighbor intervals", 413);
      for (let i = 0; i < times.length - 1; i++) {
        const from = times[i]!,
          to = times[i + 1]!;
        const matches = Map.groupBy(
          edges.filter(({ s }) => s.from <= from && s.to >= to),
          (e) => e.entity,
        );
        const result = resolveCandidates({ ...w, from, to }, q, new Set(matches.keys()), bound.catalog);
        windows.push({
          ...result,
          candidates: result.candidates.map((c) => ({
            ...c,
            neighbor: proof({ ...matches.get(c.entity)![0]!.s, from, to }),
            neighborIdentity: chainProof(w, [neighbor.entity]),
          })),
        });
      }
    }
    return { ...meta, windows };
  }

  stageDocument(input: unknown, scopes: string[]) {
    return this.documents.stage(input, scopes);
  }
  async document(input: unknown, scopes: string[]) {
    const draft = await this.documents.get(input, scopes);
    const { k } = await head(this.db);
    const bindings = await bindingReviews(this.db, draft.scope, k, draft.proposals);
    return { ...draft, reviewedAt: k, bindings };
  }
  async commitDocument(input: unknown, scopes: string[]) {
    return this.publisher.publish(await this.documents.prepare(input, scopes));
  }
  async ingestDocument(input: unknown, scopes: string[]) {
    const draft = await this.stageDocument(input, scopes);
    const bindings = await bindingReviews(this.db, draft.scope, draft.base, draft.proposals);
    const reasons = [];
    if (bindings.length) reasons.push("identity-binding");
    if (draft.deprecation?.some((d) => d.review)) reasons.push("deprecation");
    if (draft.failures.length) reasons.push("failed-chunks");
    if (!draft.proposals.length) reasons.push("no-proposals");
    if (draft.proposals.some((p) => !p.validFrom)) reasons.push("missing-date");
    if (draft.proposals.some((p) => p.negative)) reasons.push("negation");
    if (
      draft.proposals.some(
        (p) =>
          "scalar" in p.value &&
          typeof p.value.scalar !== "string" &&
          !p.quote.toLowerCase().includes(String(p.value.scalar)),
      )
    )
      reasons.push("nonliteral-scalar");
    if (reasons.length) return { status: "review" as const, draft, bindings, reasons };
    const receipt = await this.commitDocument(
      { stage: draft.stage, base: draft.base, operation: "ingest-" + draft.stage },
      scopes,
    );
    return { status: "published" as const, stage: draft.stage, receipt };
  }

  async replay(input: unknown, scopes: string[]) {
    const { observation, base, operation } = replaySchema.parse(input);
    const [rows] = await this.db.query<[{ body: string; sourceBody: string }[]]>(
      "SELECT body, origin.body AS sourceBody FROM $rid WHERE domain IN $scopes AND disposition != 'accepted'",
      { rid: record("observation", observation), scopes },
    );
    check(rows[0], "Review observation unavailable", 404);
    const { claim, authority, scope, document } = JSON.parse(rows[0].body);
    const command = publishSchema.parse({
      operation,
      base,
      scope,
      authority,
      source: JSON.parse(rows[0].sourceBody),
      claims: [claim],
    });
    const linked = { ...command, replayOf: observation, documents: document ? [document] : undefined };
    return this.publisher.publish(linked);
  }

  async extract(text: string) {
    const { inference } = this.config;
    check(inference, "Configure OPENROUTER_API_KEY for extraction", 503);
    const { k, release } = await this.catalog();
    try {
      const proposals = await inference.extract(
        text,
        release.catalog.predicates.map((p) => p.id),
      );
      return { graph: this.config.graph, base: k, proposals };
    } catch {
      throw new Fault(502, "Extraction failed or returned ungrounded claims");
    }
  }

  async discover(input: unknown, scopes: string[]) {
    const { scope, predicate, k: revision } = discoverSchema.parse(input);
    check(scopes.includes(scope), "Scope unavailable", 403);
    const { graph, k, release } = await this.catalog(revision);
    const terms = groupTerms(await proposals(this.db, scope, k, release.catalog, predicate));
    const labels = await labelsFor(this.db, terms, k);
    const now = Date.now();
    const candidates = [...terms.values()].map((rows) => {
      const { summary, holdout, alternatives, examples } = analyze(
        rows,
        release.catalog,
        labels.get(candidateMapping(rows)) ?? [],
        now,
      );
      return { ...summary, holdout, alternatives, examples };
    });
    return { graph, k, catalog: release.k, scope, candidates, ...clusterTerms(terms) };
  }

  async explore(input: unknown, scopes: string[]) {
    const q = exploreSchema.parse(input);
    check(scopes.includes(q.scope), "Scope unavailable", 403);
    const { graph, k, release } = await this.catalog(q.k);
    const rows = await proposals(this.db, q.scope, k, release.catalog, q.predicate);
    return { graph, k, scope: q.scope, ...explore(rows, q) };
  }

  async align(input: unknown, scopes: string[]) {
    const q = alignSchema.parse(input);
    check(scopes.includes(q.scope), "Scope unavailable", 403);
    const { graph, k, release } = await this.catalog();
    const { config, indexes } = this.search;
    const rows = await proposals(this.db, q.scope, k, release.catalog, q.predicate);
    check(rows.length, "No unresolved candidate in this scope", 404);
    const term = termFor(rows);
    const alternatives = suggest(term, release.catalog);
    const result = { graph, k, scope: q.scope, predicate: q.predicate, alternatives, advisory: true };
    if (!q.useModel && !q.useEmbeddings) return result;
    check(config.alignmentScopes?.includes(q.scope), "Model alignment disabled for this scope", 403);
    check(!q.useModel || config.aligner, "Alignment provider unavailable", 503);
    check(
      rows.every((o) => o.kind === term.kind && o.claim.qualifiers.unit === term.unit),
      "Resolve mixed kinds or units before model alignment",
      409,
    );
    let semantic;
    if (q.useEmbeddings) {
      check(config.inference, "Embedding provider unavailable", 503);
      semantic = await semanticSuggestions(
        term,
        release.catalog,
        config.inference,
        config.dimensions,
        indexes.width,
      );
    }
    return {
      ...result,
      semantic,
      decision: q.useModel ? await config.aligner!(term, release.catalog, semantic) : undefined,
    };
  }

  async crosswalk(input: unknown, scopes: string[]) {
    const q = crosswalkSchema.parse(input);
    check(scopes.includes(q.scope), "Scope unavailable", 403);
    if (q.action === "apply") return this.publisher.publish(q);
    const { graph, release } = await this.catalog(q.snapshot);
    const { preview } = await planCrosswalk(this.db, graph, q, release.catalog);
    const { catalog } = (await this.catalog()).release;
    const progress = catalog.crosswalks?.find((m) => m.fingerprint === preview.fingerprint);
    return { ...preview, cursor: progress?.cursor ?? 0 };
  }

  async evaluate(input: unknown, scopes: string[]) {
    const q = evaluationSchema.parse(input);
    check(scopes.includes(q.scope), "Scope unavailable", 403);
    return this.publisher.publish(q);
  }
  async audits(scopes: string[]) {
    return audits(this.db, scopes, (await head(this.db)).k);
  }
  async monitor(input: unknown, scopes: string[]) {
    const q = monitorSchema.parse(input);
    check(scopes.includes(q.scope), "Scope unavailable", 403);
    const { k, release } = await this.catalog(q.k);
    return monitor(this.db, q.scope, q.predicate, k, release);
  }
  async rollback(input: unknown, scopes: string[]) {
    check(scopes.includes("public"), "Scope unavailable", 403);
    return this.publisher.publish(rollbackSchema.parse(input));
  }

  // Revisit reviewed drafts after a cooldown, a restart or a policy switch.
  // Recheck every gate under the publisher fence before committing one term.
  async promoteReady() {
    const { k, release } = await this.catalog();
    if (release.catalog.mode === "fixed" || !release.catalog.governance?.automatic) return;
    const [terms] = await this.db.query<[{ term: string }[]]>(
      "SELECT term FROM kg_label WHERE domain='public' AND k <= $k GROUP BY term ORDER BY term",
      { k },
    );
    const known = vocabulary(release.catalog);
    for (const { term: predicate } of terms) {
      if (known.has(predicate)) continue;
      const report = await this.discover({ predicate, k }, ["public"]);
      const draft = report.candidates[0];
      if (!draft || draft.blockers.length) continue;
      return this.evaluate(
        {
          operation: "governance-" + digest([k, predicate]),
          base: k,
          predicate,
          reviewer: "system",
          dataset: "previously-audited",
          labels: [],
        },
        ["public"],
      );
    }
  }

  async review(scopes: string[]) {
    const { graph, k } = await this.catalog();
    const [rows] = await this.db.query<[{ body: string; k: number }[]]>(
      `
      SELECT body, k FROM kg_observation WHERE k <= $k AND domain IN $scopes
        AND disposition != 'accepted' ORDER BY k DESC LIMIT 1001`,
      { k, scopes },
    );
    const observations = rows.slice(0, 1000).map((row) => ({ ...JSON.parse(row.body), k: row.k }));
    const candidates = [];
    let partial = rows.length > 1000;
    for (const scope of new Set(scopes)) {
      try {
        const report = await this.discover({ scope, k }, scopes);
        for (const { holdout, examples, alternatives, ...summary } of report.candidates)
          candidates.push(summary);
      } catch (error) {
        if (!(error instanceof Fault) || error.status !== 413) throw error;
        partial = true;
      }
    }
    return { graph, k, candidates, observations, partial };
  }

  private async coordinate(q: Slice) {
    const { k: latest } = await head(this.db);
    if (!q.asOf) {
      check(q.k === undefined || q.k <= latest, "Unknown revision", 404);
      return { k: q.k ?? latest };
    }
    const cutoff = Date.parse(q.asOf);
    check(q.asOf.length > 10, "Knowledge cutoff needs a timestamp with timezone");
    const [confirmed, possible] = await this.db.query<[{ rev: number }[], { k: number }[]]>(
      `
      SELECT record::id(id) AS rev FROM kg_confirmed WHERE latest <= $cutoff AND record::id(id) <= $latest ORDER BY rev DESC LIMIT 1;
      SELECT k FROM kg_ledger WHERE earliest <= $cutoff AND k <= $latest ORDER BY k DESC LIMIT 1;`,
      { cutoff, latest },
    );
    const k = confirmed[0]?.rev ?? 0;
    const upper = Math.max(k, possible[0]?.k ?? 0);
    check(k === upper || q.conservative, `Ambiguous commit time between revisions ${k} and ${upper}`, 409);
    return { k, uncertainty: k === upper ? undefined : { lower: k, upper } };
  }

  // Bind every branch to one immutable revision. The current vector index is
  // usable while the head matches. Proofs always come from full history.
  private async bind(q: Slice, scopes: string[], links = true) {
    const { from, to } = interval(q);
    const coordinate = await this.coordinate(q);
    const { k } = coordinate;
    const release = await readCatalog(this.db, k);
    const names = vocabulary(release.catalog);
    const splits = new Set(
      release.catalog.crosswalks?.filter((m) => m.rules.length > 1).map((m) => m.predicate),
    );
    const resolve = (name: string) => {
      check(!splits.has(name), "Select a canonical split target");
      const definition = names.get(name);
      check(definition?.inverse !== name, "Use a canonical predicate in traversal filters");
      return definition?.id ?? name;
    };
    function orient<T extends { predicate: string; direction: "in" | "out" }>(step: T) {
      const inverse = inversePredicate(release.catalog, step.predicate);
      return {
        ...step,
        predicate: inverse ?? resolve(step.predicate),
        direction: inverse ? (step.direction === "out" ? ("in" as const) : ("out" as const)) : step.direction,
      };
    }
    const [gaps] = this.blocked.size
      ? await this.db.query<[unknown[]]>(
          "SELECT id FROM kg_gap WHERE k <= $k AND domain IN $scopes LIMIT 1",
          { k, scopes },
        )
      : [[]];
    return {
      meta: {
        graph: this.config.graph,
        ...coordinate,
        from,
        to,
        catalog: release.k,
        historicalGap: gaps.length > 0,
      },
      resolve,
      orient,
      catalog: release.catalog,
      identities: links ? await identityView(this.db, scopes, { k, from, to }) : [],
    };
  }

  private async view(q: Slice, scopes: string[], captured?: Awaited<ReturnType<Graph["bind"]>>) {
    const view = await this.boundedView(q, scopes, captured ?? (await this.bind(q, scopes)), MAX_ROWS);
    check(view, "Exact view too large. Narrow the selectors or interval.", 413);
    return view;
  }

  private async boundedView(
    q: Slice,
    scopes: string[],
    captured: Awaited<ReturnType<Graph["bind"]>>,
    max: number,
  ) {
    const { meta, resolve, identities, catalog } = captured;
    const { k, from, to } = meta;
    const inverse = q.predicate && inversePredicate(catalog, q.predicate);
    const subject = inverse ? undefined : q.subject;
    const filter = [
      eligible,
      ...(subject ? [identities.length ? "subj IN $members" : "subj = $subject"] : []),
      ...(q.predicate ? ["pred = $predicate"] : []),
    ].join(" AND ");
    const [rows] = await this.db.query<[{ kt: number; body: string }[]]>(
      `SELECT kt, body FROM kg_assertion WHERE ${filter} LIMIT $cap`,
      {
        scopes,
        k,
        from,
        to,
        predicate: inverse || (q.predicate && resolve(q.predicate)),
        subject,
        members: subject && identities.length ? members(identities, subject) : undefined,
        cap: max + 1,
      },
    );
    if (rows.length > max) return;
    const rivals: Segment[] = [];
    const selector = inverse && q.subject ? { object: q.subject, rivals } : undefined;
    const windows = selector && !identities.length ? identityWindows([], from, to) : identities;
    const segments = windows.length
      ? project(rows.map(decode), windows, catalog, subject, selector)
      : resolveVisible(rows.map(decode), from, to);
    return { meta, segments, rivals, reconciled: rows.length };
  }

  async query(
    input: unknown,
    scopes: string[],
    beforeEncode?: () => Promise<void>,
    options?: ExpansionOptions,
  ) {
    const parsed = querySchema.parse(input);
    const q = { ...parsed, candidates: parsed.candidates ?? this.config.candidates ?? 160 };
    check(
      Number.isSafeInteger(q.candidates) && q.candidates > 0 && q.candidates <= 1024,
      "Invalid candidate count",
    );
    check(q.semantic !== "strict" || q.query, "Strict semantic mode requires query text");
    const requested = q.plan ?? this.config.plan ?? "exact";
    const budget = q.budget ?? this.config.budget ?? "fixed";
    if (requested !== "exact" && q.query)
      check(!q.prefix, "Use indexDimensions to configure native prefix width");
    const captured = await this.bind(q, scopes);
    const { config, indexes, embeddings } = this.search;
    check(q.prefix <= config.dimensions, "Prefix exceeds the configured embedding dimensions");
    const { meta, resolve } = captured;
    const inverse = q.predicate && inversePredicate(captured.catalog, q.predicate);
    const retrieve = async () => {
      const retrieval: Retrieval = {
        requested,
        used: "exact",
        budget,
        identityWindows: captured.identities.length,
      };
      // A small subject slice can be proved and scored in one pass. The
      // extra row distinguishes a complete slice from a truncated probe.
      const small =
        !inverse &&
        requested !== "exact" &&
        budget === "adaptive" &&
        q.query &&
        q.subject &&
        q.semantic !== "off"
          ? await this.boundedView(q, scopes, captured, 128)
          : undefined;
      if (small) retrieval.route = "small-subject";
      // A failed native scan or history retry must not charge for a second
      // provider request, even when the first attempt timed out.
      let encoding: Promise<number[] | undefined> | undefined;
      const encode = () =>
        (encoding ??= (async () => {
          await beforeEncode?.();
          return embeddings.encodeQuery(q.query!);
        })());
      if (!inverse && requested !== "exact" && q.query && !small) {
        try {
          const indexed = await indexedQuery(
            this.db,
            indexes,
            encode,
            {
              ...q,
              k: meta.k,
              from: meta.from,
              to: meta.to,
              scopes,
              query: q.query,
              plan: requested,
              budget,
              predicate: q.predicate && resolve(q.predicate),
            },
            captured.identities.length
              ? { windows: captured.identities, catalog: captured.catalog }
              : undefined,
          );
          if ("all" in indexed) return indexed;
          retrieval.fallback = indexed.fallback;
        } catch (error) {
          if (error instanceof Fault) throw error;
          retrieval.fallback = "index-unavailable";
        }
      }
      const { segments, rivals, reconciled } = small ?? (await this.view(q, scopes, captured));
      retrieval.reconciled = reconciled;
      const dense =
        q.query && q.semantic !== "off"
          ? await embeddings.forQuery(segments, q.semantic === "strict", encode)
          : undefined;
      const all = rank(segments, {
        ...meta,
        query: q.query ?? "",
        limit: MAX_ROWS,
        throughout: q.throughout,
        vectors: dense?.vectors,
        queryVector: dense?.queryVector,
        prefix: q.prefix,
        candidates: q.candidates,
      });
      return {
        all,
        segments: rivals.length ? [...segments, ...rivals] : segments,
        retrieval,
        semanticUsed: Boolean(dense?.queryVector),
        coverage: dense?.coverage ?? "not-requested",
        approximate: all.approximate,
        partial: false,
      };
    };
    const { segments, all, retrieval, semanticUsed, coverage, approximate, partial } = await retrieve();
    const hits = all.hits.slice(0, q.limit);
    const disputed = hits.flatMap((hit) => hit.segments.filter((s) => s.disputed));
    const disputes = segments.filter(
      (s) =>
        s.disputed &&
        disputed.some(
          (other) => other.version.slot === s.version.slot && other.from < s.to && s.from < other.to,
        ),
    );
    return {
      ...meta,
      hits,
      disputes,
      ...(q.expand
        ? { expansion: await expandHits({ ...captured, db: this.db, scopes }, hits, q.expand, options) }
        : {}),
      approximate,
      truncated: partial || all.hits.length > q.limit,
      count: q.query ? undefined : all.hits.length,
      coverage,
      semanticUsed,
      retrieval,
      model: q.query && q.semantic !== "off" ? config.model : undefined,
    };
  }

  async diff(input: unknown, scopes: string[]) {
    const { before, after, ...q } = diffSchema.parse(input);
    check(before < after, "Expected increasing graph revisions");
    if (!q.at && !q.from && !q.to) q.at = new Date().toISOString();
    const load = (k: number) => this.view({ ...q, k, conservative: false }, scopes);
    const [left, right] = await Promise.all([load(before), load(after)]);
    const delta = changesBetween(left.segments, right.segments);
    return {
      before: left.meta,
      after: right.meta,
      count: delta.length,
      truncated: delta.length > q.limit,
      changes: delta
        .slice(0, q.limit)
        .map((c) => ({ ...c, before: c.before.map(proof), after: c.after.map(proof) })),
    };
  }

  async path(
    input: unknown,
    scopes: string[],
    options?: { progress: { visited: number }; onDispute: (s: Segment, prefix: Segment[]) => void },
  ) {
    const q = pathSchema.parse(input);
    const captured = await this.bind(q, scopes);
    const context = { ...captured, scopes, db: this.db };
    const { meta, identities } = captured;
    if (!q.steps) return { ...meta, ...(await shortest(context, { ...q, end: q.end! })) };
    const steps = q.steps.map(captured.orient);
    const progress = options?.progress ?? { visited: 0 };
    const found: Path[] = [];
    let partial = false;
    // Bound empty frontiers as well as successful edge visits. Unrelated
    // identity boundaries must not create an unbounded series of reads.
    let probes = 0;
    for (const w of identities.length ? identities : [undefined]) {
      const from = w?.from ?? meta.from,
        to = w?.to ?? meta.to;
      let rivals: Segment[] = [];
      const onDispute =
        options &&
        ((s: Segment, prefix: Segment[]) => {
          options.onDispute(s, prefix);
          for (const rival of rivals) {
            if (rival.version.slot !== s.version.slot) continue;
            const from = Math.max(s.from, rival.from),
              to = Math.min(s.to, rival.to);
            if (from >= to) continue;
            if (progress.visited >= 200) {
              partial = true;
              break;
            }
            progress.visited++;
            options.onDispute({ ...rival, from, to }, prefix);
          }
        });
      const walk = traverse({
        steps,
        from,
        to,
        progress,
        onDispute,
        start: w ? w.canonical(q.start) : q.start,
        end: w && q.end ? w.canonical(q.end) : q.end,
        limit: q.limit - found.length,
      });
      let turn = walk.next();
      while (!turn.done) {
        if (++probes > 200) return { ...meta, paths: found, partial: true };
        const { nodes, step, remaining } = turn.value;
        const read = await readFrontier(
          context,
          w,
          nodes,
          step.direction,
          { allow: [step.predicate] },
          remaining,
        );
        partial ||= read.partial;
        rivals = read.rivals;
        turn = walk.next(read.segments);
      }
      const identity = w ? chainProof(w, q.end ? [q.start, q.end] : [q.start]) : undefined;
      for (const path of turn.value.paths) found.push(identity ? { ...path, identity } : path);
      if (turn.value.partial) {
        partial = true;
        break;
      }
    }
    return { ...meta, paths: found, partial };
  }
}

/** Public evidence exposes effective periods and immutable provenance only.
 * Knowledge closures and original unclipped periods stay inside the service. */
export function proof(s: Segment) {
  const { id, subject, predicate, value, qualifiers, negative, scope, evidence, fact } = s.version;
  return {
    from: s.from,
    to: s.to,
    disputed: s.disputed,
    id,
    fact,
    subject,
    predicate,
    value,
    qualifiers,
    negative,
    scope,
    evidence,
    ...(s.version.identity ? { identity: s.version.identity } : {}),
  };
}
