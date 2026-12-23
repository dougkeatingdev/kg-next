import { readFile } from "node:fs/promises";
import type { Surreal } from "surrealdb";
import { z } from "zod";
import { check, digest, type Publication } from "./contracts";
import { record } from "./database";
import { surfaces } from "./indexes";

// Keep removal keys in an independent, access-controlled manifest. This is
// logical removal on startup, before readers, embeddings or replay can run.
const manifest = z.strictObject({
  graph: z.string(),
  format: z.literal("kg-removal-v1"),
  tags: z.array(z.string().regex(/^[0-9a-f]{64}$/)),
});
export const subjectTag = (id: string) => digest(["subject", id.trim()]);
export const sourceTag = (sourceKey: string) => digest(["source", sourceKey]);

function subjects(claim: Publication["claims"][number], extra: string[] = []) {
  return [claim.subject, ...("entity" in claim.value ? [claim.value.entity] : []), ...extra];
}

export function allowSource(blocked: Set<string>, command: Publication, key: string) {
  check(
    !blocked.has(sourceTag(key)) &&
      command.claims.every((c) =>
        subjects(c, command.source.subjects).every((id) => !blocked.has(subjectTag(id))),
      ),
    "This publication is covered by a removal",
    410,
  );
}

type Observation = {
  sourceKey: string;
  claim: Publication["claims"][number];
  subjects?: string[];
  scope: string;
};

export async function reconcileRemovals(db: Surreal, graph: string, file?: string) {
  const [saved] = await db.query<[string[]]>("SELECT VALUE tag FROM kg_removed");
  const blocked = new Set(saved);
  if (!file) return blocked;
  const request = manifest.parse(JSON.parse(await readFile(file, "utf8")));
  check(request.graph === graph, "Removal manifest belongs to a different graph");
  if (request.tags.every((tag) => blocked.has(tag))) return blocked;
  request.tags.forEach((tag) => blocked.add(tag));

  // Conservatively remove the complete source revision, including all other
  // claims sharing those bytes. Never attempt to redact a span in place.
  const [rows] = await db.query<[{ body: string; k: number }[]]>("SELECT body, k FROM kg_observation");
  const entries = rows.map(({ body, k }) => ({ ...(JSON.parse(body) as Observation), k }));
  const affected = new Set<string>();
  const [drafts] = await db.query<[{ sourceKey: string }[]]>(
    "SELECT sourceKey FROM kg_document WHERE tags CONTAINSANY $blocked",
    { blocked: [...blocked] },
  );
  for (const { sourceKey } of drafts) {
    affected.add(sourceKey);
    blocked.add(sourceTag(sourceKey));
  }
  const anchors = new Set<string>();
  for (const { claim, sourceKey, subjects: extra } of entries) {
    const matched = subjects(claim, extra).filter((id) => blocked.has(subjectTag(id)));
    if (matched.length || blocked.has(sourceTag(sourceKey))) {
      affected.add(sourceKey);
      blocked.add(sourceTag(sourceKey));
      matched.forEach((id) => anchors.add(digest(id)));
    }
  }
  const removed = entries.filter((o) => affected.has(o.sourceKey));
  const revisions = [...new Set(removed.map((o) => o.k))];
  const gaps = [
    ...new Map(removed.map((o) => [o.k, { rid: record("gap", o.k), domain: o.scope, k: o.k }])).values(),
  ];
  const tags = [...blocked]
    .filter((tag) => !saved.includes(tag))
    .map((tag) => ({ rid: record("removed", tag), tag }));
  const sources = [...affected].map((key) => record("source", key));
  const [scopes] = await db.query<[{ domain: string; generation?: string }[]]>(
    "SELECT domain, generation FROM kg_surface",
  );
  const discard = scopes
    .flatMap(({ domain, generation }) => Object.values(surfaces(domain, generation)))
    .map((table) => `DELETE ${table} WHERE job IN $jobs;`)
    .join("\n");
  await db.query(
    `
    BEGIN TRANSACTION;
    FOR $item IN $tags { CREATE $item.rid SET tag = $item.tag; };
    FOR $gap IN $gaps { UPSERT $gap.rid SET domain = $gap.domain, k = $gap.k; };
    IF array::len($sources) > 0 {
      LET $audited = (SELECT VALUE k FROM kg_audit WHERE sources CONTAINSANY $sources);
      DELETE kg_label WHERE k IN $audited;
      DELETE kg_audit WHERE k IN $audited;
      UPDATE kg_ledger SET receipt = '', fingerprint = '' WHERE k IN $audited;
      LET $observations = (SELECT VALUE id FROM kg_observation WHERE origin IN $sources);
      LET $versions = (SELECT VALUE id FROM kg_assertion WHERE evidence CONTAINSANY $observations);
      LET $jobs = (SELECT VALUE id FROM kg_search WHERE assertion IN $versions);
      ${discard}
      DELETE kg_search WHERE assertion IN $versions;
      DELETE kg_arc WHERE assertion IN $versions;
      DELETE kg_identity WHERE evidence CONTAINSANY $observations;
      DELETE kg_assertion WHERE id IN $versions;
      DELETE kg_observation WHERE id IN $observations;
      DELETE kg_document WHERE sourceKey IN $keys;
      DELETE kg_source WHERE id IN $sources;
      DELETE kg_entity WHERE id IN $anchors;
      UPDATE kg_ledger SET receipt = '', fingerprint = '' WHERE k IN $revisions;
    };
    COMMIT TRANSACTION;`,
    {
      sources,
      tags,
      revisions,
      gaps,
      keys: [...affected],
      anchors: [...anchors].map((key) => record("entity", key)),
    },
  );
  return blocked;
}
