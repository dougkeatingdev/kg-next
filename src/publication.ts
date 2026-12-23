import type { Surreal } from "surrealdb";
import {
  type Catalog,
  type Evaluation,
  type Rollback,
  type Publication,
  check,
  digest,
  Fault,
  interpret,
  validateRelease,
} from "./contracts";
import { record } from "./database";
import { type Version, OPEN, type Evidence } from "./types";
import { identityCatalog, identityEdits, validateChangeTypes } from "./identity";
import { prepareCrosswalk } from "./crosswalk";
import type { ApplyCrosswalk } from "./crosswalk-schema";
import { prepareTimeline } from "./timeline";
import { allowSource } from "./removal";
import { searchEntry, searchRef, projectionRefs, type SearchIndexes } from "./indexes";
import { prepareEvaluation, prepareRollback, type Report } from "./governance";

export type Head = {
  k: number;
  fence: number;
  model: string;
  generation?: string;
  dimensions?: number;
  width?: number;
};
export type Release = { k: number; catalog: Catalog };
type Receipt = {
  graph: string;
  k: number;
  catalog: number;
  closed: number;
  created: number;
  evaluation?: Report;
  crosswalk?: Awaited<ReturnType<typeof prepareCrosswalk>>["progress"];
  rollback?: { promotion: number; predicate: string };
  observations: { uid: string; disposition: string; reason?: string }[];
};
type Ledger = { k: number; fingerprint: string; receipt: string; earliest: number };
type Row = { body: string; kt: number };
type Command =
  | (Publication & {
      identity?: true;
      replayOf?: string;
      stage?: string;
      stageCatalog?: number;
      documents?: NonNullable<Evidence["document"]>[];
    })
  | { operation: string; base: number; catalog: Catalog }
  | ApplyCrosswalk
  | Evaluation
  | Rollback;
export const decode = ({ body, kt }: Row): Version => ({ ...JSON.parse(body), knownTo: kt });

export async function head(db: Surreal) {
  const [row] = await db.query<[Head]>("SELECT * FROM ONLY kg_head:root");
  return row;
}
export async function readCatalog(db: Surreal, k: number): Promise<Release> {
  const [rows] = await db.query<[{ body: string; k: number }[]]>(
    "SELECT k, body FROM kg_release WHERE k <= $k ORDER BY k DESC LIMIT 1",
    { k },
  );
  const last = rows[0];
  return last
    ? { k: last.k, catalog: JSON.parse(last.body) }
    : { k: 0, catalog: { mode: "learned", predicates: [] } };
}

// All decisions, including absence of a prior value, depend on the entire head.
// There is deliberately no network inference inside this transaction.
const transaction = `
  BEGIN TRANSACTION;
  LET $h = (SELECT * FROM ONLY kg_head:root);
  IF $h.fence != $owner OR $h.k != $base OR $h.model != $model OR $h.generation != $generation { THROW 'KG_STALE'; };
  UPDATE kg_head:root SET k = $next;
  CREATE $ledgerId CONTENT $ledgerRow;
  IF $doc != NONE {
    LET $changed = (UPDATE $doc SET committed=$next WHERE committed=NONE RETURN id);
    IF array::len($changed)!=1 { THROW 'KG_DOCUMENT_CONFLICT'; };
  };
  FOR $rid IN $identityClose { UPDATE $rid SET kt=$next; };
  FOR $link IN $identityCreate { CREATE $link.rid CONTENT $link.data; };
  IF $newCatalog != NONE { CREATE $catalogId CONTENT $newCatalog; };
  IF $audit != NONE {
    CREATE $auditId CONTENT $audit;
    FOR $label IN $labels { CREATE $label.rid CONTENT $label.data; };
  };
  IF $origin != NONE {
    LET $old = (SELECT * FROM $origin);
    IF array::len($old) = 0 {
      CREATE $origin CONTENT $sourceRow;
    } ELSE IF $old[0].fingerprint != $sourceRow.fingerprint OR $old[0].body != $sourceRow.body {
      THROW 'KG_SOURCE_CONFLICT';
    };
  };
  FOR $ob IN $observations { CREATE $ob.rid CONTENT $ob.data; };
  FOR $c IN $closing {
    UPDATE $c.rid SET kt = $next;
    UPDATE $c.search SET kt = $next;
    UPDATE $c.lex SET kt = $next;
    UPDATE $c.archive SET kt = $next;
    DELETE $c.live;
    IF $c.arc != NONE { UPDATE $c.arc SET kt = $next; };
  };
  FOR $node IN $anchors { UPSERT $node SET id = $node; };
  FOR $entry IN $creating {
    CREATE $entry.rid CONTENT $entry.data;
    IF $entry.arc != NONE {
      LET $a = $entry.data.anchor;
      LET $b = $entry.data.target;
      LET $edge = $entry.arc;
      RELATE $a->$edge->$b CONTENT $entry.relation;
    };
    IF $entry.search != NONE {
      CREATE $entry.search CONTENT $entry.job;
      CREATE $entry.lex CONTENT $entry.text;
    };
  };
  COMMIT TRANSACTION;
`;

const arc = (v: Version) =>
  "entity" in v.value && !v.negative && v.action !== "retract" ? record("arc", v.id) : undefined;

function rows(versions: Version[], model: string, generation: string) {
  const nodes = new Map<string, ReturnType<typeof record>>();
  function entity(id: string) {
    const key = digest(id);
    const ref = record("entity", key);
    nodes.set(key, ref);
    return ref;
  }
  const creating = versions.map((v) => {
    const coords = { domain: v.scope, pred: v.predicate, vf: v.from, vt: v.to, kf: v.knownFrom, kt: OPEN };
    const rid = record("assertion", v.id);
    const data = {
      ...coords,
      uid: v.id,
      subj: v.subject,
      slot: v.slot,
      fact: v.fact,
      anchor: entity(v.subject),
      ...("entity" in v.value ? { target: entity(v.value.entity) } : { literal: v.value.scalar }),
      evidence: v.evidence.map((e) => record("observation", e.observation)),
      body: JSON.stringify(v),
    };
    return {
      rid,
      data,
      arc: arc(v),
      relation: { ...coords, assertion: rid },
      ...(v.action === "retract" ? {} : searchEntry(v, model, generation)),
    };
  });
  return { creating, anchors: [...nodes.values()] };
}

export async function claimPublisher(db: Surreal, model: string) {
  const [rows] = await db.query<[Head[]]>(
    `
    UPSERT kg_head:root SET k = k ?? 0, fence = (fence ?? 0) + 1, model = model ?? $model
      WHERE model = NONE OR model = $model RETURN AFTER;`,
    { model },
  );
  check(rows[0], "Embedding configuration differs from this graph. Reindex before switching models.", 409);
  return rows[0].fence;
}

export class Publisher {
  private tail = Promise.resolve();
  constructor(
    private db: Surreal,
    private graph: string,
    private model: string,
    private fence: number,
    private clockErrorMs: number,
    private indexes: SearchIndexes,
    private blocked = new Set<string>(),
  ) {}

  publish(cmd: Command) {
    const task = this.tail.then(() => this.commit(cmd));
    this.tail = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  private async confirm(k: number) {
    // An absent confirmation leaves a conservative UTC ambiguity window.
    await this.db
      .query("CREATE $rid SET latest = $latest", {
        rid: record("confirmed", k),
        latest: Date.now() + this.clockErrorMs,
      })
      .catch(() => {});
  }

  private async commit(cmd: Command): Promise<Receipt> {
    const { db, model } = this;
    const { generation } = this.indexes;
    const ledgerId = record("ledger", digest(cmd.operation));
    const fingerprint = digest(cmd);
    const replay = async () => {
      const [rows] = await db.query<[Ledger[]]>("SELECT * FROM $ledgerId", { ledgerId });
      if (!rows[0]) return;
      check(rows[0].receipt, "Publication evidence has been removed", 410);
      check(rows[0].fingerprint === fingerprint, "Operation ID already used for different input", 409);
      await this.confirm(rows[0].k);
      return JSON.parse(rows[0].receipt) as Receipt;
    };
    const prior = await replay();
    if (prior) return prior;
    const h = await head(db);
    check(
      h.fence === this.fence && (h.generation ?? "") === generation && cmd.base === h.k,
      "Stale base revision or publisher",
      409,
    );
    const k = h.k + 1;
    check(k < OPEN, "Revision space exhausted", 409);
    const release = await readCatalog(db, h.k);
    const decision =
      "labels" in cmd ? await prepareEvaluation(db, cmd, release.catalog, this.blocked) : undefined;
    const undo = "promotion" in cmd ? await prepareRollback(db, cmd, release) : undefined;
    const crosswalk =
      "action" in cmd
        ? await prepareCrosswalk(
            db,
            this.graph,
            cmd,
            (await readCatalog(db, cmd.snapshot)).catalog,
            release.catalog,
            this.blocked,
          )
        : undefined;
    const catalog =
      "catalog" in cmd ? cmd.catalog : (decision?.catalog ?? undo?.catalog ?? crosswalk?.catalog);
    if (catalog && !undo) validateRelease(release.catalog, catalog, Boolean(crosswalk));
    if ("replayOf" in cmd && cmd.scope === "public") {
      check(
        !release.catalog.crosswalks?.some((m) => m.predicate === cmd.claims[0]!.predicate),
        "Public observation is managed by a crosswalk",
        409,
      );
    }
    const isIdentity = "identity" in cmd && cmd.identity;
    if ("stage" in cmd)
      check(cmd.stageCatalog === release.k, "Catalog changed since extraction. Restage this source.", 409);
    const input =
      "source" in cmd ? interpret(cmd, isIdentity ? identityCatalog : release.catalog, release.k) : undefined;
    if ("source" in cmd) allowSource(this.blocked, cmd, input!.sourceKey);
    const inputs = input ? [input] : (decision?.inputs ?? crosswalk?.inputs ?? []);
    const changes = inputs.flatMap((i) => i.changes);
    if (!isIdentity) await validateChangeTypes(db, changes, catalog ?? release.catalog, h.k);
    const observations = inputs.flatMap((i) => i.observations);
    const slots = [...new Set(changes.map((c) => c.slot))];
    const [current] = slots.length
      ? await db.query<[Row[]]>(
          `SELECT body, kt FROM ${isIdentity ? "kg_identity" : "kg_assertion"} WHERE domain = $scope AND slot IN $slots AND kt = $open`,
          { scope: changes[0]!.scope, slots, open: OPEN },
        )
      : [[]];
    const existing = current.map(decode);
    if (crosswalk) {
      const snapshot = crosswalk.progress.snapshot;
      check(
        !existing.some(
          (v) =>
            v.knownFrom > snapshot &&
            v.action !== "assert" &&
            changes.some((c) => c.slot === v.slot && c.from < v.to && c.to > v.from),
        ),
        "A later correction conflicts with this replay",
        409,
      );
    }
    const { close, create } = prepareTimeline(existing, changes, k);
    if (undo) close.push(...undo.close);
    const identity = isIdentity ? await identityEdits(db, changes[0]!.scope, k, close, create) : undefined;
    if (!isIdentity && changes.length) await this.indexes.ensure(changes[0]!.scope);
    const receipt: Receipt = {
      graph: this.graph,
      k,
      catalog: catalog ? k : release.k,
      evaluation: decision?.evaluation,
      crosswalk: crosswalk?.progress,
      rollback: undo?.rollback,
      closed: close.length,
      created: create.length,
      observations: observations.map(({ uid, disposition, reason }) => ({
        uid,
        disposition,
        reason,
      })),
    };
    const origin = input ? record("source", input.sourceKey) : undefined;
    const arrived = Date.now();
    const params = {
      owner: this.fence,
      generation: generation || undefined,
      model,
      base: cmd.base,
      next: k,
      ledgerId,
      doc: "stage" in cmd && cmd.stage ? record("document", cmd.stage) : undefined,
      identityClose: identity?.closes ?? [],
      identityCreate: identity?.creates ?? [],
      ledgerRow: {
        k,
        fingerprint,
        arrived,
        earliest: arrived - this.clockErrorMs,
        receipt: JSON.stringify(receipt),
      },
      catalogId: record("release", k),
      newCatalog: catalog ? { k, body: JSON.stringify(catalog) } : undefined,
      auditId: record("audit", k),
      audit: decision?.audit ?? undo?.audit ?? crosswalk?.audit,
      labels: decision?.labels ?? [],
      origin,
      sourceRow:
        "source" in cmd
          ? { domain: cmd.scope, fingerprint: input!.fingerprint, body: JSON.stringify(cmd.source) }
          : undefined,
      observations: observations.map((o) => ({
        rid: record("observation", o.uid),
        data: {
          domain: o.scope,
          k,
          disposition: o.disposition,
          term: o.claim.predicate,
          origin: record("source", o.sourceKey),
          body: JSON.stringify(o),
        },
      })),
      closing: (identity ? [] : close).map((v) => ({
        ...projectionRefs(v.scope, v.id, generation),
        rid: record("assertion", v.id),
        search: searchRef(v.id, generation),
        arc: arc(v),
      })),
      ...rows(identity ? [] : create, model, generation),
    };
    for (let attempt = 0; ; attempt++) {
      try {
        await db.query(transaction, params);
        break;
      } catch (e) {
        const saved = await replay();
        if (saved) return saved;
        const error = String(e);
        if (error.includes("KG_DOCUMENT_CONFLICT"))
          throw new Fault(409, "This document stage has already been committed");
        if (error.includes("KG_SOURCE_CONFLICT"))
          throw new Fault(409, "Source revision already has different content");
        if (error.includes("KG_STALE")) throw new Fault(409, "Stale base revision or publisher");
        if (
          attempt >= 2 ||
          !/transaction conflict|commit conflict|write conflict|can be retried/i.test(error)
        )
          throw e;
        await Bun.sleep(5 * 2 ** attempt);
      }
    }
    await this.confirm(k);
    return receipt;
  }
}
