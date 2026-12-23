// bun --no-env-file scripts/governance-demo.ts
import assert from "node:assert/strict";
import { Graph, proof } from "../src/graph";

const graph = await Graph.open({
  graph: "governance_demo",
  endpoint: "mem://",
  model: "offline",
  dimensions: 2,
  allowedScopes: [],
});
const scopes = ["public"];
const term = { scope: "public", predicate: "operates" };
const query = { predicate: term.predicate, at: "2026-05-01", limit: 100 };

function policy(base: number, automatic: boolean) {
  return graph.release({
    base,
    operation: automatic ? "enable" : "shadow",
    catalog: {
      mode: "seeded",
      predicates: [{ id: "owns", kind: "entity", cardinality: "set" }],
      governance: { automatic, window: "revision", cooldownMs: 0 },
    },
  });
}

function publish(base: number, first: number, size: number) {
  let text = "";
  const claims = Array.from({ length: size }, (_, i) => {
    const subject = "operator-" + (first + i);
    const entity = "machine-" + (first + i);
    const start = text.length;
    text += subject + " operates " + entity + ".\n";
    return {
      subject,
      predicate: term.predicate,
      value: { entity },
      start,
      end: text.length - 1,
      validFrom: "2026-01-01",
      validTo: "2027-01-01",
    };
  });
  const id = (size === 1 ? "holdout-" : "support-") + first;
  return graph.publish({
    base,
    operation: id,
    scope: term.scope,
    claims,
    source: { id, family: "family-" + id, revision: "1", text },
  });
}

try {
  let { k } = await policy(0, false);
  for (let i = 0; i < 3; i++) k = (await publish(k, 10 * i, 10)).k;
  const support = (await graph.discover(term, scopes)).candidates[0];
  assert(support?.readyForEvaluation && support.subjects === 30 && support.families === 3);
  assert.equal(support.holdout.length, 0);

  // Every later source has a fresh subject, family and text. Correctness is
  // constructed by the fixture, not assessed by a real external reviewer.
  const labels = [];
  for (let i = 30; i < 89; i++) {
    const receipt = await publish(k, i, 1);
    k = receipt.k;
    labels.push({ observation: receipt.observations[0]!.uid, correct: true });
  }
  const draft = (await graph.discover(term, scopes)).candidates[0]!;
  assert.deepEqual(draft.holdout.map((h) => h.observation).sort(), labels.map((l) => l.observation).sort());
  const shadow = await graph.evaluate(
    {
      ...term,
      operation: "synthetic-review",
      base: k,
      reviewer: "fixture",
      dataset: "synthetic-only",
      labels,
    },
    scopes,
  );
  assert.equal(shadow.evaluation?.promoted, false);
  assert.deepEqual(shadow.evaluation.blockers, ["shadow-only"]);
  assert.equal((await graph.query(query, scopes)).count, 0);

  const enabled = await policy(shadow.k, true);
  const promotion = await graph.promoteReady();
  assert(promotion?.evaluation?.promoted);
  assert.equal(promotion.k, enabled.k + 1);
  assert.equal(await graph.promoteReady(), undefined);
  const catalog = await graph.catalog();
  assert.equal(catalog.k, promotion.k);
  assert.deepEqual(catalog.release.catalog.predicates.map((p) => p.id).sort(), ["operates", "owns"]);
  const prior = await graph.query({ ...query, k: enabled.k }, scopes);
  const current = await graph.query(query, scopes);
  assert.equal(prior.count, 0);
  assert.equal(current.count, 89);
  const segment = current.hits.flatMap((hit) => hit.segments).find((s) => s.version.subject === "operator-0");
  assert(segment && segment.version.knownFrom === promotion.k);
  const example = proof(segment);
  assert.equal(example.evidence[0]?.source, "support-0");
  assert.equal(example.evidence[0]?.quote, "operator-0 operates machine-0.");
  const { audits } = await graph.audits(scopes);
  assert.deepEqual(
    audits.map((a) => a.k),
    [promotion.k, shadow.k],
  );
  assert.equal(audits[1].labels.length, 59);
  assert.equal(audits[0].labels.length, 0);

  console.log(
    JSON.stringify(
      {
        caveat:
          "Synthetic sources and 59 deliberately correct labels demonstrate policy behavior only. No real-world precision estimate.",
        predicate: term.predicate,
        support: { subjects: support.subjects, families: support.families },
        shadow: {
          k: shadow.k,
          labels: labels.length,
          lowerBound: shadow.evaluation.lowerBound,
          blockers: shadow.evaluation.blockers,
        },
        automaticEnabled: { k: prior.k, verifiedFacts: prior.count },
        activation: { k: current.k, verifiedFacts: current.count, secondPromotion: false },
        audits: audits.map((a) => ({ k: a.k, reviewer: a.reviewer, promoted: a.evaluation.promoted })),
        proof: example,
      },
      null,
      2,
    ),
  );
} finally {
  await graph.close();
}
