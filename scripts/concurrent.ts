import { strict as assert } from "node:assert";
import { Graph } from "../src/graph";
import { engine } from "../src/database";

// All slots change in every publication. Any result containing mixed values,
// old provenance at a new K or a partial set of proofs fails the check.
const scope = "race";
const slots = 32;
const rounds = 20;
const readers = 4;
const graph = await Graph.open({
  graph: "race",
  endpoint: "mem://",
  model: "race-fixture-v1",
  allowedScopes: [scope],
  dimensions: 64,
  indexDimensions: 32,
  inference: {
    extract: async () => [],
    embed: async (texts) => {
      await Bun.sleep(3);
      return texts.map((t) => {
        const id = Number(t.match(/unit(\d+)/)?.[1] ?? 0);
        return Array.from({ length: 64 }, (_, i) => Math.sin((id + 1) * (i + 1) * 0.91));
      });
    },
  },
});

async function publish(k: number) {
  const label = "version" + k;
  const receipt = await graph.publish({
    base: k - 1,
    operation: label,
    scope,
    source: { id: "register", revision: String(k), family: "synthetic", text: label },
    claims: Array.from({ length: slots }, (_, i) => ({
      subject: "unit" + i,
      predicate: "machine",
      value: { scalar: label },
      start: 0,
      end: label.length,
      action: "replace",
      validFrom: "2026-01-01",
    })),
  });
  assert.equal(receipt.k, k);
  assert.equal(receipt.created, slots);
  assert.equal(receipt.closed, k === 2 ? 0 : slots);
}

try {
  await graph.release({
    operation: "schema",
    base: 0,
    catalog: { mode: "fixed", predicates: [{ id: "machine", kind: "string", cardinality: "one" }] },
  });
  await publish(2);
  assert.equal(await graph.embeddings.drain(slots), slots);
  let committed = 2;
  let overlap = 0,
    verified = 0;
  const surfaces: Record<string, number> = {};
  const coverage: Record<string, number> = {};
  const elapsed: number[] = [];
  const started = performance.now();
  async function writer() {
    for (let k = 3; k <= rounds + 2; k++) {
      await publish(k);
      committed = k;
      assert.equal(await graph.embeddings.drain(slots), slots);
    }
  }
  async function reader(id: number) {
    for (let i = 0; i < rounds * 2; i++) {
      const before = committed;
      const start = performance.now();
      const pinned = (id + i) % 4 === 0;
      const response = await graph.query(
        {
          plan: id % 2 ? "history" : "dual",
          query: "machine",
          k: pinned ? 2 : undefined,
          at: "2026-05-01",
          limit: slots,
        },
        [scope],
      );
      elapsed.push(performance.now() - start);
      if (committed !== before) overlap++;
      const { retrieval, hits, k } = response;
      assert.equal(retrieval.fallback, undefined);
      assert.equal(hits.length, slots);
      assert.equal(new Set(hits.map((h) => h.fact)).size, slots);
      if (pinned) assert.equal(k, 2);
      else assert.ok(k >= before);
      surfaces[retrieval.used] = (surfaces[retrieval.used] ?? 0) + 1;
      coverage[response.coverage] = (coverage[response.coverage] ?? 0) + 1;
      for (const hit of hits) {
        assert.equal(hit.segments.length, 1);
        const v = hit.segments[0]!.version;
        assert.deepEqual(v.value, { scalar: "version" + k });
        assert.equal(v.evidence[0]!.revision, String(k));
        assert.equal(v.evidence[0]!.quote, "version" + k);
        assert.equal(v.knownFrom, k);
        verified++;
      }
    }
  }
  const tasks = await Promise.allSettled([writer(), ...Array.from({ length: readers }, (_, n) => reader(n))]);
  for (const task of tasks) if (task.status === "rejected") throw task.reason;
  assert.ok(overlap > 0);
  elapsed.sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        engine,
        bun: Bun.version,
        store: "mem",
        readers,
        slots,
        rounds,
        corrections: rounds * slots,
        reads: elapsed.length,
        readsAcrossCommit: overlap,
        verifiedProofs: verified,
        surfaces,
        coverage,
        failures: 0,
        elapsedMs: performance.now() - started,
        readP95Ms: elapsed[Math.ceil(elapsed.length * 0.95) - 1],
        method:
          "Closed loop, one publishing and embedding task, four concurrent readers, every fourth read pinned to the first data revision. Synthetic lexical and vector matches.",
      },
      null,
      2,
    ),
  );
} finally {
  await graph.close();
}
