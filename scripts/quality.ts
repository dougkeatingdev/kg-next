// bun --no-env-file scripts/quality.ts
import assert from "node:assert/strict";
import { Graph, proof } from "../src/graph";
import type { Inference, Segment } from "../src/types";

// Synthetic features only. Hash unknown tokens into both the prefix and tail
// so unseen queries also have a defined cosine. No relevance labels are inputs.
const synonyms = new Map([
  ["automobile", "car"],
  ["vehicle", "car"],
  ["doctor", "physician"],
  ["hospital", "clinic"],
  ["battery", "cell"],
  ["maker", "manufacturer"],
]);
function embed(text: string) {
  const vector = Array<number>(128).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? ["unknown"]) {
    let hash = 2166136261;
    for (const char of synonyms.get(word) ?? word) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    for (const index of [hash & 63, 64 + ((hash >>> 8) & 63)]) vector[index] = vector[index]! + 1;
  }
  return vector;
}
const inference: Inference = {
  embed: async (texts) => texts.map(embed),
  extract: async () => {
    throw new Error("Fixture uses reviewed assertions");
  },
};

const publicOnly = ["public"];
const cleared = ["public", "staff"];
const may = "2026-05-01";
const old = 2;
const current = 4;
const initial = [
  ["Mill", "owner", "Atlas"],
  ["Atlas", "region", "North"],
  ["Birch", "region", "South"],
  ["Lime", "product", "car"],
  ["Ocean", "product", "car"],
  ["Rose", "product", "cell"],
  ["Juniper", "specialty", "clinic physician"],
  ...Array.from({ length: 54 }, (_, i) => ["Plant" + i, "product", "component" + i]),
];
const labels = new Map<string, { source: string; start: number; scope: string }>();
async function publish(graph: Graph, base: number, rows: string[][], scope = "public") {
  const id = "fixture" + base;
  let text = "";
  const claims = rows.map(([subject, predicate, entity]) => {
    const start = text.length;
    const quote = [subject, predicate, entity].join(" ");
    labels.set(quote, { source: id, start, scope });
    text += quote + "\n";
    return {
      subject,
      predicate,
      value: { entity },
      start,
      end: start + quote.length,
      validFrom: base === 2 ? "2026-04-01" : "2026-01-01",
      validTo: base === 2 ? "2026-07-01" : null,
      action: base === 2 ? "replace" : "assert",
    };
  });
  const result = await graph.publish({
    base,
    operation: id,
    scope,
    claims,
    source: { id, text, family: id, revision: "1" },
  });
  assert.equal(result.k, base + 1);
}

type View = { k: number; at: string; scopes: string[] };
type Case = View & { query: string; relevant: string[]; required?: boolean };
const now = { k: current, at: may, scopes: publicOnly };
const cases: Case[] = [
  { ...now, k: old, query: "Mill", relevant: ["Mill owner Atlas"], required: true },
  { ...now, query: "Mill", relevant: ["Mill owner Birch"], required: true },
  { ...now, at: "2026-07-01", query: "Mill", relevant: ["Mill owner Atlas"], required: true },
  { ...now, query: "car", relevant: ["Lime product car", "Ocean product car"] },
  { ...now, query: "automobile", relevant: ["Lime product car", "Ocean product car"] },
  { ...now, query: "hospital doctor", relevant: ["Juniper specialty clinic physician"] },
  { ...now, query: "battery", relevant: ["Rose product cell"] },
  { ...now, scopes: cleared, query: "Cobalt", relevant: ["Cobalt product turbine"], required: true },
  { ...now, query: "Cobalt", relevant: [] },
  { ...now, query: "quasar", relevant: [] },
];

function verify(segment: Segment, view: View) {
  const p = proof(segment);
  const from = Date.parse(view.at);
  assert.equal(p.from, from);
  assert.equal(p.to, from + 86400000);
  assert(segment.version.knownFrom <= view.k && view.k < segment.version.knownTo);
  assert(!p.disputed && !p.negative && p.id && p.fact && "entity" in p.value);
  const quote = [p.subject, p.predicate, p.value.entity].join(" ");
  const label = labels.get(quote);
  assert(
    label && label.scope === p.scope && view.scopes.includes(p.scope),
    "Unexpected or forbidden fact: " + quote,
  );
  assert.equal(p.evidence.length, 1);
  const e = p.evidence[0]!;
  assert.deepEqual(
    [e.source, e.revision, e.start, e.end, e.quote],
    [label.source, "1", label.start, label.start + quote.length, quote],
  );
  if (p.subject === "Mill") {
    const corrected = view.k >= 3 && view.at >= "2026-04-01" && view.at < "2026-07-01";
    assert.equal(p.value.entity, corrected ? "Birch" : "Atlas");
  }
  if (p.scope === "staff") assert(view.k >= current);
  return quote;
}

function metrics(ranked: string[], relevant: string[]) {
  const found = ranked.map((item, i) => (relevant.includes(item) ? i + 1 : 0)).filter(Boolean);
  const dcg = (positions: number[]) =>
    positions.filter((i) => i <= 10).reduce((s, i) => s + 1 / Math.log2(i + 1), 0);
  return {
    recall: found.length / relevant.length,
    ndcg: dcg(found) / dcg(relevant.map((_, i) => i + 1)),
    reciprocalRank: found.length ? 1 / found[0]! : 0,
  };
}

async function evaluate(graph: Graph, plan: "exact" | "dual", semantic: "strict" | "off") {
  const answerable: (View &
    ReturnType<typeof metrics> & {
      query: string;
      relevant: string[];
      used: string;
      returned: number;
      first: string | null;
    })[] = [];
  const unanswerable = [];
  for (const c of cases) {
    const { k, at, scopes, query, relevant } = c;
    const response = await graph.query({ plan, semantic, k, at, query, limit: 50 }, scopes);
    const expected =
      plan === "exact" ? "exact" : semantic === "off" ? "lexical" : k === current ? "hnsw" : "diskann";
    assert.equal(response.k, k);
    assert(!response.historicalGap && !response.retrieval.fallback, JSON.stringify(response.retrieval));
    assert.equal(response.retrieval.used, expected);
    assert.equal(response.semanticUsed, semantic === "strict");
    if (semantic === "strict") assert.equal(response.coverage, "complete");
    const ranked = response.hits.map((hit) => {
      assert.equal(hit.segments.length, 1);
      return verify(hit.segments[0]!, c);
    });
    assert.equal(new Set(ranked).size, ranked.length);
    const detail = {
      query,
      k,
      at,
      scopes,
      used: expected,
      returned: ranked.length,
      first: ranked[0] ?? null,
    };
    if (!relevant.length) {
      unanswerable.push(detail);
      continue;
    }
    if (c.required) assert.equal(ranked[0], relevant[0], "Missing reference proof for " + query);
    answerable.push({ ...detail, relevant, ...metrics(ranked, relevant) });
  }
  const mean = (key: "recall" | "ndcg" | "reciprocalRank") =>
    answerable.reduce((sum, row) => sum + row[key], 0) / answerable.length;
  return {
    plan,
    semantic,
    "Recall@50": mean("recall"),
    "nDCG@10": mean("ndcg"),
    MRR: mean("reciprocalRank"),
    answerable,
    unanswerable: { nonEmpty: unanswerable.filter((x) => x.returned > 0).length, cases: unanswerable },
  };
}

async function checkPaths(graph: Graph) {
  const paths = [];
  for (const k of [old, current]) {
    for (const end of ["North", "South"]) {
      const steps = ["owner", "region"].map((predicate) => ({ predicate, direction: "out" }));
      const result = await graph.path({ k, at: may, start: "Mill", end, steps, limit: 2 }, publicOnly);
      const expected = end === (k === old ? "North" : "South");
      assert.equal(result.k, k);
      assert(!result.partial && !result.historicalGap);
      assert.equal(result.paths.length, expected ? 1 : 0);
      const path = result.paths[0];
      if (path) {
        const middle = k === old ? "Atlas" : "Birch";
        assert.deepEqual(path.nodes, ["Mill", middle, end]);
        assert.deepEqual([path.from, path.to], [Date.parse(may), Date.parse(may) + 86400000]);
        assert.deepEqual(
          path.edges.map((edge) => verify(edge, { ...now, k })),
          ["Mill owner " + middle, middle + " region " + end],
        );
      }
      paths.push({ k, at: may, end, expected, proofs: path?.edges.map(proof) ?? [] });
    }
  }
  return paths;
}

const graph = await Graph.open({
  graph: "quality",
  endpoint: "mem://",
  model: "synthetic-v1",
  inference,
  dimensions: 128,
  indexDimensions: 64,
  allowedScopes: cleared,
});
try {
  await graph.release({
    base: 0,
    operation: "catalog",
    catalog: {
      mode: "fixed",
      predicates: ["owner", "region", "product", "specialty"].map((id) => ({
        id,
        kind: "entity",
        cardinality: "one",
      })),
    },
  });
  await publish(graph, 1, initial);
  await publish(graph, 2, [["Mill", "owner", "Birch"]]);
  await publish(graph, 3, [["Cobalt", "product", "turbine"]], "staff");
  while (await graph.embeddings.drain(64)) {
    /* drain all pending fixture jobs */
  }
  await graph.indexes.sync();
  const results = [];
  for (const plan of ["exact", "dual"] as const) {
    for (const semantic of ["off", "strict"] as const) results.push(await evaluate(graph, plan, semantic));
  }
  console.log(
    JSON.stringify(
      {
        dataset:
          "Synthetic micro-corpus with handcrafted binary relevance labels and local hashed synonym vectors",
        metrics: "Macro means over answerable cases. MRR is measured within 50 returned ranks.",
        caveat: "Nonempty lists count retrieved candidates. Dense search has no abstention threshold.",
        results,
        paths: await checkPaths(graph),
      },
      null,
      2,
    ),
  );
} finally {
  await graph.close();
}
