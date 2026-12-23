import { Surreal, RecordId } from "surrealdb";
import { createNodeEngines, engineVersion } from "@surrealdb/node";
import { check } from "./contracts";

export const engine = engineVersion();
export const record = (table: string, id: string | number) => new RecordId("kg_" + table, id);

// Indexed coordinates are regular typed fields. Serialized payloads preserve
// verbatim source data, qualifier keys and the exact interpretation at write time.
const bounds = { domain: "string", vf: "int", vt: "int", kf: "int", kt: "int", pred: "string" };
const tables = {
  head: {
    k: "int",
    fence: "int",
    model: "string",
    generation: "option<string>",
    dimensions: "option<int>",
    width: "option<int>",
  },
  migration: {
    generation: "string",
    model: "string",
    dimensions: "int",
    width: "int",
    base: "int",
    through: "int",
    state: "string",
  },
  ledger: { k: "int", fingerprint: "string", earliest: "int", arrived: "option<int>", receipt: "string" },
  confirmed: { latest: "int" },
  removed: { tag: "string" },
  gap: { domain: "string", k: "int" },
  surface: { generation: "option<string>", domain: "string", width: "int", complete: "bool" },
  release: { k: "int", body: "string" },
  audit: { domain: "string", k: "int", sources: "array<record<kg_source>>", body: "string" },
  label: { domain: "string", k: "int", term: "string", mapping: "string", uid: "string", correct: "bool" },
  source: { domain: "string", fingerprint: "string", body: "string" },
  observation: {
    domain: "string",
    k: "int",
    disposition: "string",
    term: "option<string>",
    origin: "record<kg_source>",
    body: "string",
  },
  entity: {},
  identity: {
    ...bounds,
    slot: "string",
    subj: "string",
    evidence: "array<record<kg_observation>>",
    body: "string",
  },
  document: {
    domain: "string",
    sourceKey: "string",
    fingerprint: "string",
    body: "string",
    committed: "option<int>",
    tags: "array<string>",
  },
  assertion: {
    ...bounds,
    uid: "string",
    subj: "string",
    slot: "string",
    fact: "string",
    anchor: "record<kg_entity>",
    target: "option<record<kg_entity>>",
    literal: "option<string | bool | number>",
    evidence: "array<record<kg_observation>>",
    body: "string",
  },
  arc: { ...bounds, assertion: "record<kg_assertion>" },
  search: {
    generation: "option<string>",
    ...bounds,
    uid: "string",
    assertion: "record<kg_assertion>",
    rendering: "string",
    model: "string",
    phase: "string",
    attempts: "int",
    retryAt: "int",
    embedding: "option<array<float>>",
  },
};

export const schema =
  Object.entries(tables)
    .map(([name, columns]) => {
      const table = "kg_" + name;
      const kind = name === "arc" ? "TYPE RELATION IN kg_entity OUT kg_entity ENFORCED" : "TYPE NORMAL";
      return `DEFINE TABLE IF NOT EXISTS ${table} ${kind} SCHEMAFULL PERMISSIONS NONE;
    ${Object.entries(columns)
      .map(([key, type]) => `DEFINE FIELD IF NOT EXISTS ${key} ON ${table} TYPE ${type};`)
      .join("\n")}`;
    })
    .join("\n") +
  `
  DEFINE INDEX IF NOT EXISTS ledger_order ON kg_ledger FIELDS k UNIQUE;
  DEFINE INDEX IF NOT EXISTS release_order ON kg_release FIELDS k UNIQUE;
  DEFINE INDEX IF NOT EXISTS lookup_fact ON kg_assertion FIELDS subj, pred, domain, vf;
  DEFINE INDEX IF NOT EXISTS active_slot ON kg_assertion FIELDS slot, domain, kt;
  DEFINE INDEX IF NOT EXISTS identity_view ON kg_identity FIELDS domain, kt, kf;
  DEFINE INDEX IF NOT EXISTS document_source ON kg_document FIELDS sourceKey;
  DEFINE INDEX IF NOT EXISTS fanout ON kg_arc FIELDS in, pred, domain, vf;
  DEFINE INDEX IF NOT EXISTS fanin ON kg_arc FIELDS out, pred, domain, vf;
  DEFINE INDEX IF NOT EXISTS pending ON kg_search FIELDS phase, retryAt;
  DEFINE INDEX IF NOT EXISTS projection_origin ON kg_search FIELDS domain;
  DEFINE INDEX IF NOT EXISTS by_domain_slot ON kg_assertion FIELDS slot;
  DEFINE ANALYZER IF NOT EXISTS kg_words TOKENIZERS blank, punct FILTERS lowercase;
  DEFINE INDEX IF NOT EXISTS review ON kg_observation FIELDS domain, disposition, k;
  DEFINE INDEX IF NOT EXISTS proposals ON kg_observation FIELDS domain, disposition, term, k;
  DEFINE INDEX IF NOT EXISTS audits ON kg_audit FIELDS domain, k;
  DEFINE INDEX IF NOT EXISTS labels ON kg_label FIELDS mapping, k;
`;

export async function openDatabase(graph: string, endpoint: string) {
  check(/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(graph), "Invalid graph ID");
  check(
    endpoint === "mem://" || endpoint.startsWith("surrealkv://"),
    "Expected an embedded SurrealDB endpoint",
  );
  const db = new Surreal({ engines: createNodeEngines() });
  try {
    await db.connect(endpoint);
    await db.use({ namespace: "kg_next", database: graph });
    await db.query(schema);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
