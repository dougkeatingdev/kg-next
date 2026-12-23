import { createHash } from "node:crypto";
import type { Surreal } from "surrealdb";
import type { z } from "zod";
import { check, digest, documentSchema, commitDocumentSchema, publishSchema, stageSchema } from "./contracts";
import { record } from "./database";
import { extractDocument } from "./document";
import type { Calibration } from "./calibration";
import type { createDecision } from "./decision";
import { decode, head, readCatalog } from "./publication";
import { subjectTag, sourceTag } from "./removal";
import { bindingReviews } from "./identity";
import type { Evidence, Inference, Version } from "./types";

type Request = z.infer<typeof stageSchema>;
type Stage = Request &
  Awaited<ReturnType<typeof extractDocument>> & {
    stage: string;
    base: number;
    catalog: number;
    model: string;
    deprecation?: { assertion: string; probability?: number; review: boolean }[];
  };
type Stored = { body: string; fingerprint: string; committed?: number };
type Config = {
  askScopes?: string[];
  decisionModel?: ReturnType<typeof createDecision>;
  calibration?: Calibration;
  inference?: Inference;
  documentScopes?: string[];
  extractionModel?: string;
};
type Commit = z.infer<typeof commitDocumentSchema>;

// Operational staging has no effect on graph time. Concurrent requests with
// the same scope and operation share a single provider run in this process.
export class Documents {
  private pending = new Map<string, { fingerprint: string; task: Promise<Stage> }>();
  constructor(
    private db: Surreal,
    private config: Config,
    private blocked: Set<string>,
    private fence: number,
    private visible?: (scope: string, k: number, at: string, v: Version) => Promise<boolean>,
  ) {}

  private async read(stage: string, scopes: string[]) {
    const [rows] = await this.db.query<[Stored[]]>(
      "SELECT body,fingerprint,committed FROM $rid WHERE domain IN $scopes",
      { rid: record("document", stage), scopes },
    );
    return rows[0];
  }
  async get(input: unknown, scopes: string[]) {
    const { stage } = documentSchema.parse(input);
    const row = await this.read(stage, scopes);
    check(row, "Document stage unavailable", 404);
    return { ...(JSON.parse(row.body) as Stage), committed: row.committed };
  }

  async stage(input: unknown, scopes: string[]) {
    const q = stageSchema.parse(input);
    check(scopes.includes(q.scope), "Scope unavailable", 403);
    if (q.deprecate) {
      check(
        this.config.documentScopes?.includes(q.scope) && this.config.askScopes?.includes(q.scope),
        "Deprecation checks disabled for this scope",
        403,
      );
      check(
        this.config.decisionModel && this.config.calibration?.deprecate && this.visible,
        "Deprecation calibration or provider unavailable",
        503,
      );
      check(
        q.source.text.length <= 4000,
        "Deprecation checks require a passage of at most 4000 characters",
        413,
      );
    }
    const stage = digest(["stage-v1", q.scope, q.operation]);
    const fingerprint = digest(q);
    const task = this.pending.get(stage);
    if (task) {
      check(task.fingerprint === fingerprint, "Stage operation already in use", 409);
      return task.task;
    }
    const running = this.run(q, stage, fingerprint).finally(() => this.pending.delete(stage));
    this.pending.set(stage, { fingerprint, task: running });
    return running;
  }
  private async run(q: Request, stage: string, fingerprint: string): Promise<Stage> {
    const { scope, source } = q;
    const existing = await this.read(stage, [scope]);
    if (existing) {
      check(existing.fingerprint === fingerprint, "Stage operation already used for different input", 409);
      return JSON.parse(existing.body);
    }
    check(this.config.documentScopes?.includes(scope), "Document extraction disabled for this scope", 403);
    check(this.config.inference, "Document extraction requires a configured provider", 503);
    const sourceKey = digest([scope, source.id, source.revision]);
    const tags = new Set([sourceTag(sourceKey), ...(source.subjects ?? []).map(subjectTag)]);
    const permitted = () =>
      check(![...tags].some((tag) => this.blocked.has(tag)), "Document is covered by a removal", 410);
    permitted();
    const origin = record("source", sourceKey);
    const sourceBody = JSON.stringify(source);
    const [prior] = await this.db.query<[{ body: string }[]]>("SELECT body FROM $origin", { origin });
    check(
      !prior.length || prior[0]?.body === sourceBody,
      "Source revision already has different content",
      409,
    );
    const { k, fence } = await head(this.db);
    check(fence === this.fence, "Stale document writer", 409);
    const release = await readCatalog(this.db, k);
    const candidates: Version[] = [];
    if (q.deprecate) {
      const at = q.validFrom ?? new Date().toISOString();
      for (const assertion of q.deprecate) {
        const [rows] = await this.db.query<[{ body: string; kt: number }[]]>(
          "SELECT body,kt FROM $rid WHERE domain=$scope AND kf<=$k AND kt>$k",
          { rid: record("assertion", assertion), scope, k },
        );
        const candidate = rows[0] && decode(rows[0]);
        check(
          candidate &&
            candidate.id === assertion &&
            candidate.scope === scope &&
            !candidate.negative &&
            candidate.action !== "retract" &&
            (await this.visible!(scope, k, at, candidate)),
          "Deprecation candidate unavailable",
          409,
        );
        tags.add(subjectTag(candidate.subject));
        if ("entity" in candidate.value) tags.add(subjectTag(candidate.value.entity));
        for (const proof of candidate.evidence)
          tags.add(sourceTag(digest([scope, proof.source, proof.revision])));
        candidates.push(candidate);
      }
      permitted();
    }
    const overlap = q.overlap ?? Math.min(512, Math.floor(q.chunkSize / 4));
    const output = await extractDocument(
      source.text,
      release.catalog.predicates.map((p) => p.id),
      this.config.inference,
      { chunkSize: q.chunkSize, overlap, validFrom: q.validFrom, validTo: q.validTo },
    );
    for (const proposal of output.proposals) {
      tags.add(subjectTag(proposal.subject));
      if ("entity" in proposal.value) tags.add(subjectTag(proposal.value.entity));
    }
    permitted();
    const deprecation: NonNullable<Stage["deprecation"]> = [];
    for (const candidate of candidates) {
      const current = await head(this.db);
      check(current.fence === fence && current.k === k, "Stale deprecation candidates", 409);
      const { id: assertion, subject, predicate, value, qualifiers } = candidate;
      const fact = JSON.stringify({ subject, predicate, value, qualifiers });
      check(fact.length <= 4000, "Deprecation candidate too large", 413);
      try {
        const { output } = await this.config.decisionModel!(fact, [source.text], "deprecate");
        if (!Number.isFinite(output) || output < 0 || output > 1) throw new Error("Invalid probability");
        deprecation.push({
          assertion,
          probability: output,
          review: output >= this.config.calibration!.deprecate!.threshold,
        });
      } catch {
        deprecation.push({ assertion, review: true });
      }
    }
    const result = {
      ...q,
      overlap,
      stage,
      base: k,
      catalog: release.k,
      model: this.config.extractionModel ?? "injected",
      ...output,
      ...(q.deprecate ? { deprecation } : {}),
    };
    const sourceRow = {
      domain: scope,
      body: sourceBody,
      fingerprint: createHash("sha256").update(source.text).digest("hex"),
    };
    // Register immutable source bytes with the draft. Claims enter verified
    // storage only through the publisher's separate fenced transaction.
    try {
      await this.db.query(
        `BEGIN TRANSACTION;
        IF (SELECT VALUE fence FROM ONLY kg_head:root)!=$fence { THROW 'KG_STALE'; };
        IF $pinned != NONE AND (SELECT VALUE k FROM ONLY kg_head:root)!=$pinned { THROW 'KG_STALE'; };
        LET $prior=(SELECT * FROM $origin);
        IF array::len($prior)=0 { CREATE $origin CONTENT $source; }
        ELSE IF $prior[0].body!=$source.body { THROW 'KG_SOURCE_CONFLICT'; };
        CREATE $rid CONTENT $draft;
        COMMIT TRANSACTION;`,
        {
          fence,
          pinned: q.deprecate ? k : undefined,
          origin,
          source: sourceRow,
          rid: record("document", stage),
          draft: { domain: scope, sourceKey, fingerprint, body: JSON.stringify(result), tags: [...tags] },
        },
      );
    } catch (error) {
      if (/KG_STALE|KG_SOURCE_CONFLICT|conflict/i.test(String(error)))
        check(false, "Document staging conflict", 409);
      throw error;
    }
    return result;
  }

  async prepare(input: unknown, scopes: string[]) {
    const request = commitDocumentSchema.parse(input);
    const { stage, operation, base, reviewer } = request;
    const draft = await this.get({ stage }, scopes);
    if (draft.deprecation) {
      check(base === draft.base, "Stale deprecation candidates", 409);
      check(
        reviewer || !draft.deprecation.some((d) => d.review),
        "Deprecation review requires a named reviewer",
        409,
      );
    }
    check(
      request.selections || !draft.failures.length,
      "Review the failed chunks and explicitly select evidence",
      409,
    );
    const selections: NonNullable<Commit["selections"]> =
      request.selections ?? draft.proposals.map((_, index) => ({ index }));
    check(selections.length, "No grounded proposals to publish", 409);
    check(new Set(selections.map((s) => s.index)).size === selections.length, "Duplicate proposal selection");
    const documents: NonNullable<Evidence["document"]>[] = [];
    const claims = selections.map((s) => {
      const p = draft.proposals[s.index];
      check(p, "Unknown proposal index");
      const validFrom = s.validFrom ?? p.validFrom;
      check(validFrom, "Review undated proposals before publication", 409);
      const objectMention = "entity" in p.value ? p.value.entity : undefined;
      check(!s.objectId || objectMention, "A scalar cannot be linked to an entity");
      check(!(s.subjectId || s.objectId) || reviewer, "Entity binding requires a named reviewer");
      documents.push({
        stage,
        index: s.index,
        chunks: p.chunks,
        model: draft.model,
        reviewer,
        subjectMention: p.subject,
        objectMention,
      });
      return {
        subject: s.subjectId ?? p.subject,
        predicate: p.predicate,
        value: s.objectId ? { entity: s.objectId } : p.value,
        start: p.start,
        end: p.end,
        negative: p.negative,
        validFrom,
        validTo: s.validTo === undefined ? p.validTo : s.validTo,
      };
    });
    const command = publishSchema.parse({
      operation,
      base,
      scope: draft.scope,
      authority: draft.authority,
      source: draft.source,
      claims,
    });
    const reviews = await bindingReviews(this.db, draft.scope, base, command.claims);
    for (const r of reviews) {
      const selection = selections[r.index]!;
      check(
        r.role === "subject" ? selection.subjectId : selection.objectId,
        "Review the registered alias and explicitly bind each affected mention",
        409,
      );
    }
    return { ...command, stage, stageCatalog: draft.catalog, documents };
  }
}
