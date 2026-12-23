import { expect, test } from "bun:test";
import { Graph } from "../src/graph";
import { subjectTag } from "../src/removal";
import { mkdtemp, rm } from "node:fs/promises";

const scopes = ["public"];
const term = { scope: "public", predicate: "operates" };
const at = { predicate: term.predicate, at: "2026-05-01", limit: 100 };

function scenario(name: string, run: (g: Graph) => Promise<void>) {
  test(
    name,
    async () => {
      const g = await Graph.open({
        graph: "governance",
        endpoint: "mem://",
        model: "test",
        dimensions: 2,
        allowedScopes: [],
      });
      try {
        await run(g);
      } finally {
        await g.close();
      }
    },
    20_000,
  );
}

async function configure(g: Graph, automatic = true, mode = "learned") {
  await g.release({
    operation: "policy",
    base: 0,
    catalog: { mode, predicates: [], governance: { automatic, window: "revision", cooldownMs: 0 } },
  });
}

function document(base: number, first: number, size = 1) {
  let text = "";
  const claims = Array.from({ length: size }, (_, offset) => {
    const subject = "operator-" + (first + offset);
    const entity = "machine-" + (first + offset);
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
  return {
    operation: "ingest-" + base,
    base,
    scope: term.scope,
    claims,
    source: { id: "source-" + base, family: "family-" + base, revision: "1", text },
  };
}

async function support(g: Graph) {
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const result = await g.publish(document(i + 1, i * 10, 10));
    ids.push(...result.observations.map((o) => o.uid));
  }
  return ids;
}

async function sample(g: Graph, automatic = true) {
  await configure(g, automatic);
  const training = await support(g);
  const labels = [];
  for (let i = 0; i < 59; i++) {
    const result = await g.publish(document(4 + i, 30 + i));
    labels.push({ observation: result.observations[0]!.uid, correct: true });
  }
  const { k, candidates } = await g.discover(term, scopes);
  expect(candidates).toHaveLength(1);
  const candidate = candidates[0]!;
  expect(candidate.holdout.map((h) => h.observation).sort()).toEqual(labels.map((l) => l.observation).sort());
  return { training, k, labels };
}

function evaluation(operation: string, base: number, labels: { observation: string; correct: boolean }[]) {
  return { ...term, operation, base, reviewer: "audit", dataset: "sample", labels };
}

scenario(
  "the first eligible revision freezes support and the 59th label releases all historical evidence",
  async (g) => {
    const { training, k, labels } = await sample(g);
    const before = await g.discover({ ...term, k: 3 }, scopes);
    expect(before.candidates[0]).toMatchObject({ subjects: 20, families: 2, readyForEvaluation: false });
    const threshold = await g.discover({ ...term, k: 4 }, scopes);
    expect(threshold.candidates[0]).toMatchObject({ subjects: 30, families: 3, holdout: [] });

    const other = await g.publish({ ...document(k, 999), scope: "restricted" });
    const first = evaluation("partial", other.k, labels.slice(0, 58));
    const shadow = await g.evaluate(first, scopes);
    expect(shadow.k).toBe(other.k + 1);
    expect(shadow.evaluation!.promoted).toBe(false);
    expect(shadow.evaluation!.lowerBound).toBeCloseTo(0.05 ** (1 / 58), 12);
    expect(shadow.evaluation!.blockers.length).toBeGreaterThan(0);
    expect((await g.query(at, scopes)).count).toBe(0);

    const final = evaluation("final", shadow.k, labels.slice(58));
    await expect(g.evaluate({ ...final, base: k }, scopes)).rejects.toThrow();
    await expect(
      g.evaluate(evaluation("conflict", shadow.k, [{ ...labels[0]!, correct: false }]), scopes),
    ).rejects.toThrow();
    await expect(
      g.evaluate(evaluation("training", shadow.k, [{ observation: training[0]!, correct: true }]), scopes),
    ).rejects.toThrow();
    const foreign = { observation: other.observations[0]!.uid, correct: true };
    await expect(g.evaluate(evaluation("foreign", shadow.k, [foreign]), scopes)).rejects.toThrow();
    expect((await g.catalog()).k).toBe(shadow.k);

    const promoted = await g.evaluate(final, scopes);
    expect(promoted.k).toBe(shadow.k + 1);
    expect(promoted.evaluation!.promoted).toBe(true);
    expect(promoted.evaluation!.lowerBound).toBeCloseTo(0.05 ** (1 / 59), 12);
    expect(await g.evaluate(final, scopes)).toEqual(promoted);
    expect((await g.catalog(shadow.k)).release.catalog.predicates).toHaveLength(0);
    const catalog = await g.catalog();
    expect(catalog.k).toBe(promoted.k);
    expect(catalog.release.k).toBe(promoted.k);
    expect(catalog.release.catalog.predicates[0]).toMatchObject({
      id: "operates",
      kind: "entity",
      cardinality: "set",
    });

    const current = await g.query(at, scopes);
    expect(current.count).toBe(89);
    const versions = current.hits.map((h) => h.segments[0]!.version);
    expect(versions.every((v) => v.knownFrom === promoted.k && v.scope === "public")).toBe(true);
    expect(new Set(versions.map((v) => v.subject)).size).toBe(89);
    expect(versions.every((v) => v.evidence[0]?.quote.startsWith(v.subject + " operates "))).toBe(true);
    expect((await g.query({ ...at, k: shadow.k }, scopes)).count).toBe(0);
    expect((await g.query({ ...at, at: "2025-12-31" }, scopes)).count).toBe(0);
    expect((await g.query({ ...at, at: "2027-01-01" }, scopes)).count).toBe(0);
  },
);

for (const automatic of [true, false]) {
  scenario(
    automatic
      ? "one incorrect label fails the precision gate"
      : "perfect labels cannot override manual policy",
    async (g) => {
      const { k, labels } = await sample(g, automatic);
      if (automatic) labels[0]!.correct = false;
      const result = await g.evaluate(evaluation("audit", k, labels), scopes);
      expect(result.k).toBe(k + 1);
      expect(result.evaluation!.promoted).toBe(false);
      expect(result.evaluation!.lowerBound >= 0.95).toBe(!automatic);
      expect(result.evaluation!.blockers.length).toBeGreaterThan(0);
      expect((await g.catalog()).release.k).toBe(1);
      expect((await g.query(at, scopes)).count).toBe(0);
    },
  );
}

scenario("fixed mode quarantines novelty outside discovery", async (g) => {
  await expect(configure(g, true, "fixed")).rejects.toThrow("Fixed catalogs");
  await configure(g, false, "fixed");
  const result = await g.publish(document(1, 0));
  expect(result.observations[0]!.disposition).toBe("quarantined");
  expect((await g.discover(term, scopes)).candidates).toHaveLength(0);
});

scenario("legacy observations use the confirmed bound and source metadata for discovery", async (g) => {
  await configure(g);
  const receipt = await g.publish(document(1, 0));
  const [list] = await g.db.query<[{ body: string }[]]>("SELECT body FROM kg_observation");
  const { sourceId, fingerprint, ...old } = JSON.parse(list[0]!.body);
  await g.db.query(
    "UPDATE kg_observation SET body=$body, term=NONE; UPDATE kg_ledger SET arrived=NONE WHERE k=2; UPDATE kg_confirmed:2 SET latest=123456789",
    { body: JSON.stringify(old) },
  );
  const result = await g.explore(term, scopes);
  expect(result.observations[0]).toMatchObject({
    uid: receipt.observations[0]!.uid,
    sourceId,
    fingerprint,
    received: 123456789,
  });
});

test("policy windows and cooldown are independent of the as-of clock tolerance", async () => {
  const g = await Graph.open({
    graph: "governance_clock",
    endpoint: "mem://",
    model: "test",
    dimensions: 2,
    allowedScopes: [],
    clockErrorMs: 172_800_000,
  });
  try {
    const start = Date.now();
    await g.release({
      base: 0,
      operation: "policy",
      catalog: { mode: "learned", predicates: [], governance: { window: "revision" } },
    });
    await support(g);
    const draft = (await g.discover(term, scopes)).candidates[0]!;
    expect(draft.eligibleAt!).toBeGreaterThanOrEqual(start + 86_400_000);
    expect(draft.blockers).toContain("cooldown");
  } finally {
    await g.close();
  }
});

scenario("policy floors, cooldown, manual protection and isolated scope all apply", async (g) => {
  const operation = "policy";
  const policy = {
    mode: "seeded",
    predicates: [],
    governance: { automatic: true, window: "revision", protected: ["OPERATES"] },
  };
  for (const below of [{ minFamilies: 2 }, { minSubjects: 29 }, { minWindows: 1 }, { minPrecision: 0.949 }]) {
    expect(() =>
      g.release({
        base: 0,
        operation,
        catalog: { ...policy, governance: { ...policy.governance, ...below } },
      }),
    ).toThrow();
  }
  await g.release({ operation, base: 0, catalog: policy });
  await support(g);
  const { candidates } = await g.discover(term, scopes);
  expect(candidates[0]!.blockers).toEqual(
    expect.arrayContaining(["protected-term", "cooldown", "missing-labels"]),
  );
  const source = document(4, 990);
  await g.publish({ ...source, scope: "staff" });
  const staff = await g.discover({ ...term, scope: "staff" }, ["staff"]);
  expect(staff.candidates[0]!.blockers).toContain("owner-review-for-private-scope");
  expect(staff.candidates[0]!.subjects).toBe(1);
});

scenario("a draft with multiple units requires manual review even when all values are numeric", async (g) => {
  await configure(g);
  const source = document(1, 0, 2);
  await g.publish({
    ...source,
    claims: source.claims.map((claim, i) => ({
      ...claim,
      qualifiers: { unit: i ? "kg" : "lb" },
      value: { scalar: i },
    })),
  });
  const draft = (await g.discover(term, scopes)).candidates[0]!;
  expect(draft.blockers).toContain("incompatible-units");
  expect(draft.proposed).toBeUndefined();
});

scenario("inconsistent value kinds block an otherwise supported candidate", async (g) => {
  await configure(g);
  await support(g);
  const input = document(4, 30);
  await g.publish({ ...input, claims: [{ ...input.claims[0], value: { scalar: "machine-30" } }] });
  const { candidates } = await g.discover(term, scopes);
  expect(candidates).toHaveLength(1);
  expect(candidates[0]!.readyForEvaluation).toBe(false);
  expect(candidates[0]!.blockers.length).toBeGreaterThan(0);
});

scenario(
  "copied documents under new family IDs and replayed claims cannot manufacture support",
  async (g) => {
    await configure(g);
    const first = await g.publish(document(1, 0, 30));
    await g.publish(document(2, 0, 30));
    await g.publish(document(3, 0, 30));
    await g.replay({ operation: "retry", base: 4, observation: first.observations[0]!.uid }, scopes);
    const { candidates } = await g.discover(term, scopes);
    expect(candidates[0]).toMatchObject({
      subjects: 30,
      families: 1,
      readyForEvaluation: false,
      holdout: [],
    });
  },
);

scenario(
  "rollback closes the introduced slots and protects the retired meaning from another sweep",
  async (g) => {
    const { k, labels } = await sample(g);
    const released = await g.evaluate(evaluation("pass", k, labels), scopes);
    const undo = {
      operation: "rollback",
      promotion: released.k,
      base: released.k,
      reviewer: "owner",
      reason: "Meaning was too broad",
    };
    await expect(g.rollback(undo, ["staff"])).rejects.toThrow("Scope unavailable");
    const receipt = await g.rollback(undo, scopes);
    expect(receipt.closed).toBe(89);
    expect(await g.rollback(undo, scopes)).toEqual(receipt);
    expect((await g.query(at, scopes)).count).toBe(0);
    expect((await g.query({ ...at, k: released.k }, scopes)).count).toBe(89);
    expect(
      (await g.query({ ...at, query: "operates", plan: "dual", semantic: "off" }, scopes)).hits,
    ).toHaveLength(0);
    expect((await g.discover(term, scopes)).candidates[0]!.blockers).toContain("protected-term");
    expect(await g.promoteReady()).toBeUndefined();
    expect((await g.audits(scopes)).audits[0].rollback.promotion).toBe(released.k);
  },
);

scenario("a dependent claim prevents a cascading rollback", async (g) => {
  const { k, labels } = await sample(g);
  const released = await g.evaluate(evaluation("pass", k, labels), scopes);
  const later = await g.publish(document(released.k, 100));
  const incompatible = document(later.k, 101);
  const last = await g.publish({
    ...incompatible,
    claims: [{ ...incompatible.claims[0], value: { scalar: "conflict" } }],
  });
  expect(await g.monitor(term, scopes)).toMatchObject({
    replayed: 89,
    arrivals: 2,
    quarantined: 1,
    accepted: 1,
    quarantineRate: 0.5,
    needsReview: true,
  });
  expect(await g.monitor({ ...term, k: later.k }, scopes)).toMatchObject({
    arrivals: 1,
    quarantined: 0,
    needsReview: false,
  });
  await expect(
    g.rollback(
      { base: last.k, operation: "undo", promotion: released.k, reviewer: "owner", reason: "test" },
      scopes,
    ),
  ).rejects.toThrow("Dependent");
  expect((await g.query(at, scopes)).count).toBe(90);
});

scenario("changing a support threshold cannot discard a failing held-out label", async (g) => {
  const { k, labels } = await sample(g, false);
  labels[0]!.correct = false;
  const scored = await g.evaluate(evaluation("score", k, labels), scopes);
  const release = await g.release({
    operation: "more-training",
    base: scored.k,
    catalog: {
      mode: "learned",
      predicates: [],
      governance: { automatic: true, window: "revision", cooldownMs: 0, minSubjects: 31 },
    },
  });
  const extra = await g.publish(document(release.k, 100));
  const result = await g.evaluate(
    evaluation("recheck", extra.k, [{ observation: extra.observations[0]!.uid, correct: true }]),
    scopes,
  );
  expect(result.evaluation?.lowerBound).toBeGreaterThan(0.95);
  expect(result.evaluation?.blockers).toContain("holdout-changed");
  expect(result.evaluation?.promoted).toBe(false);
});

test("persistent shadow labels survive restart and removals invalidate dependent audits and receipts", async () => {
  const root = await mkdtemp("test/indexed-governance-");
  const config = {
    graph: "governance_disk",
    endpoint: "surrealkv://" + root + "/db",
    model: "test",
    dimensions: 2,
    allowedScopes: [],
  };
  let g: Graph | undefined;
  try {
    g = await Graph.open(config);
    const { k, labels } = await sample(g, false);
    const cmd = evaluation("score", k, labels);
    const result = await g.evaluate(cmd, scopes);
    await g.close();
    g = await Graph.open(config);
    expect((await g.discover(term, scopes)).candidates[0]!.labeled).toBe(59);
    expect((await g.audits(["restricted"])).audits).toHaveLength(0);
    expect((await g.audits(scopes)).audits[0].labels).toEqual(labels);
    expect(await g.evaluate(cmd, scopes)).toEqual(result);
    await g.release({
      operation: "enable",
      base: result.k,
      catalog: {
        mode: "seeded",
        predicates: [],
        governance: { automatic: true, window: "revision", cooldownMs: 0 },
      },
    });
    const promotion = await g.promoteReady();
    expect(promotion?.evaluation?.promoted).toBe(true);
    await g.close();
    const removalsFile = root + "/removals.json";
    await Bun.write(
      removalsFile,
      JSON.stringify({ graph: config.graph, format: "kg-removal-v1", tags: [subjectTag("operator-30")] }),
    );
    g = await Graph.open({ ...config, removalsFile });
    expect((await g.audits(scopes)).audits).toHaveLength(0);
    const [remaining] = await g.db.query<[unknown[]]>("SELECT * FROM kg_label");
    expect(remaining).toEqual([]);
    await expect(g.evaluate(cmd, scopes)).rejects.toThrow("removed");
    expect((await g.query(at, scopes)).count).toBe(88);
    expect((await g.query({ ...at, subject: "operator-30" }, scopes)).count).toBe(0);
    expect((await g.explore({ ...term, k, subject: "operator-30" }, scopes)).total).toBe(0);
  } finally {
    await g?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 30_000);
