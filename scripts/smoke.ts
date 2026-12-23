import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";

const name = process.platform === "win32" ? "kg-next.exe" : "kg-next";
const offlineOnly = process.argv.includes("--offline-only");
// Filter case-insensitively so Windows cannot retain a second spelling of a key.
const isolated = new Set([
  "OPENROUTER_API_KEY",
  "OPENROUTER_NEXT_EMBEDDING_MODEL",
  "KG_NEXT_DIMENSIONS",
  "KG_NEXT_INDEX_DIMENSIONS",
  "KG_DECISION_CALIBRATION_FILE",
]);
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !isolated.has(key.toUpperCase())),
);
const root = resolve(process.env.KG_SMOKE_TMP || tmpdir());
await mkdir(root, { recursive: true });
const dir = await mkdtemp(join(root, "kg-smoke-"));
const binary = join(dir, name);
const token = randomBytes(32).toString("hex");

async function run(
  mode: "offline" | "enabled",
  action: (call: (route: string, payload: unknown) => Promise<any>) => Promise<void>,
) {
  if (offlineOnly) assert.equal(mode, "offline");
  const child = Bun.spawn([binary, "--stop-on-eof"], {
    cwd: dir,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    env: {
      ...inherited,
      KG_ADMIN_TOKEN: token,
      KG_PORT: "0",
      KG_GRAPH: "smoke",
      KG_ENDPOINT: "surrealkv://data/graph",
      OPENROUTER_API_KEY: offlineOnly ? "" : undefined,
      KG_READERS_FILE: undefined,
      KG_REMOVALS_FILE: undefined,
      KG_EMBED_SCOPES: "",
      KG_ALIGNMENT_SCOPES: "",
      KG_DOCUMENT_SCOPES: "",
      KG_ASK_SCOPES: "",
      KG_DIMENSIONS: "1024",
      KG_INDEX_DIMENSIONS: "256",
      KG_RETRIEVAL_PLAN: "dual",
      KG_RETRIEVAL_BUDGET: "adaptive",
      KG_DENSE_CANDIDATES: "160",
    },
  });
  const timeout = setTimeout(() => child.kill(), 20000);
  try {
    const { value } = await child.stdout.getReader().read();
    const line = new TextDecoder().decode(value);
    const url = line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
    assert.ok(url, "Missing startup URL: " + line);
    assert.ok(line.includes("inference=" + mode), "Unexpected provider configuration");
    const health = (await (await fetch(url + "health")).json()) as { engine: string };
    assert.equal(health.engine, "4.1.5");
    const page = await (await fetch(url)).text();
    assert.match(page, /explorer\.js/);
    for (const asset of ["explorer.js", "explorer.css"]) {
      const response: Response = await fetch(url + asset);
      assert.equal(response.status, 200);
      assert.ok((await response.text()).length > 1000);
    }
    const example = await fetch(url + "sample/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Who owns Machine M-104?", at: "2026-05-15" }),
    });
    assert.equal(example.status, 200);
    assert.match(((await example.json()) as { answer: string }).answer, /Birch Industries/);
    const schema = await fetch(url + "sample/schema/view", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ at: "2026-05-15", k: 8, entities: [] }),
    });
    assert.equal(schema.status, 200);
    const { catalog } = (await schema.json()) as {
      catalog: { predicates: { id: string; cardinality: string }[] };
    };
    assert.equal(catalog.predicates.find((p) => p.id === "owner")?.cardinality, "one");
    assert.equal((await fetch(url + "v1/catalog")).status, 401);
    await action(async (route, payload) => {
      const res = await fetch(url + "v1/" + route, {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      assert.equal(res.status, 200, text);
      return JSON.parse(text);
    });
  } finally {
    await child.stdin.end();
    const code = await child.exited;
    clearTimeout(timeout);
    assert.equal(code, 0, "Executable did not stop cleanly");
  }
}
try {
  await copyFile(resolve("dist", name), binary);
  await run("offline", async (post) => {
    const release = await post("catalog", {
      operation: "catalog",
      base: 0,
      catalog: { mode: "fixed", predicates: [{ id: "owner", kind: "entity", cardinality: "one" }] },
    });
    assert.equal(release.k, 1);
    for (const [i, entity] of ["Atlas", "Birch"].entries()) {
      const text = entity + " owns M.";
      const receipt = await post("publish", {
        base: i + 1,
        operation: "assignment-" + i,
        scope: "public",
        source: { id: "register", family: "register", revision: String(i), text },
        claims: [
          {
            subject: "M",
            predicate: "owner",
            value: { entity },
            action: "replace",
            start: 0,
            end: text.length,
            validFrom: i ? "2026-04-01" : "2026-01-01",
            validTo: i ? "2026-07-01" : "2027-01-01",
          },
        ],
      });
      assert.equal(receipt.k, i + 2);
    }
    await post("catalog", {
      operation: "seed",
      base: 3,
      catalog: { mode: "seeded", predicates: [{ id: "owner", kind: "entity", cardinality: "one" }] },
    });
    const text = "Atlas leases M.";
    await post("publish", {
      operation: "lease",
      base: 4,
      scope: "public",
      source: { id: "lease", revision: "1", family: "leases", text },
      claims: [
        {
          subject: "Atlas",
          predicate: "leases",
          value: { entity: "M" },
          validFrom: "2026-01-01",
          start: 0,
          end: text.length,
        },
      ],
    });
    const audit = await post("schema/evaluate", {
      operation: "check",
      base: 5,
      predicate: "leases",
      reviewer: "smoke",
      dataset: "synthetic",
      labels: [],
    });
    assert.equal(audit.evaluation.promoted, false);
    assert.ok(audit.evaluation.blockers.includes("missing-labels"));
    const identity = "M is machine-7, nicknamed Lathe.";
    const mapping = await post("entities/links", {
      operation: "map",
      base: 6,
      scope: "public",
      source: { id: "mapping", revision: "1", family: "register", text: identity },
      links: [
        { entity: "M", kind: "redirect", target: "machine-7" },
        { entity: "M", kind: "alias", target: "Lathe" },
      ].map((link) => ({ ...link, validFrom: "2026-01-01", start: 0, end: identity.length })),
    });
    assert.equal(mapping.k, 7);
    const oldAnswer = await post("ask", { question: "Who owned M on 2026-05-15?", k: 2 });
    assert.equal(oldAnswer.status, "answered");
    assert.equal(oldAnswer.citations[0].quote, "Atlas owns M.");
    assert.equal(oldAnswer.trace.modelCalls.length, 0);
  });
  // The standard smoke run also exercises synthetic provider configuration.
  if (!offlineOnly) await Bun.write(join(dir, ".env"), "OPENROUTER_API_KEY=synthetic-smoke-test\n");
  await run(offlineOnly ? "offline" : "enabled", async (post) => {
    const draft = await post("schema/discover", { predicate: "leases" });
    assert.equal(draft.k, 7);
    const resolution = await post("entities/resolve", { mention: "lathe", at: "2026-05-15" });
    assert.equal(resolution.windows[0].candidates[0].entity, "machine-7");
    const answer = await post("ask", { question: "Who owns Lathe on 2026-05-15?" });
    assert.equal(answer.status, "answered");
    assert.match(answer.answer, /Birch/);
    assert.equal(answer.citations[0].quote, "Birch owns M.");
    assert.ok(answer.citations.some((c: { kind: string }) => c.kind === "identity"));
    assert.equal(answer.trace.modelCalls.length, 0);
    const canonical = await post("query", { subject: "machine-7", at: "2026-05-15" });
    assert.equal(canonical.hits[0].segments[0].identity.originalSubject, "M");
    assert.equal(canonical.hits[0].segments[0].value.entity, "Birch");
    const indexed = await post("query", { at: "2026-05-15", query: "machine-7", semantic: "off" });
    assert.equal(indexed.retrieval.budget, "adaptive");
    assert.equal(indexed.retrieval.used, "lexical");
    assert.equal(indexed.retrieval.fallback, undefined);
    assert.equal(indexed.hits[0].exact, true);
    assert.equal(indexed.hits[0].segments[0].identity.originalSubject, "M");
    const inverse = await post("paths", {
      at: "2026-05-15",
      start: "Birch",
      steps: [{ predicate: "owner", direction: "in" }],
    });
    assert.deepEqual(inverse.paths[0].nodes, ["Birch", "machine-7"]);
    const shortest = await post("paths", {
      at: "2026-05-15",
      k: 3,
      start: "M",
      end: "Birch",
      direction: "out",
      maxHops: 1,
    });
    assert.deepEqual(shortest.paths[0].nodes, ["M", "Birch"]);
    assert.equal(shortest.paths[0].edges[0].evidence[0].quote, "Birch owns M.");
    assert.equal(draft.candidates[0].subjects, 1);
    const provisional = await post("schema/explore", { query: "Atlas", predicate: "leases" });
    assert.equal(provisional.provisional, true);
    assert.equal(provisional.observations[0].quote, "Atlas leases M.");
    assert.equal((await post("query", { predicate: "leases", at: "2026-05-15" })).count, 0);
    for (const [k, at, owner] of [
      [2, "2026-05-15", "Atlas"],
      [3, "2026-05-15", "Birch"],
      [3, "2026-07-01", "Atlas"],
    ]) {
      const res = await post("query", { subject: "M", predicate: "owner", k, at });
      assert.equal(res.hits[0].segments[0].value.entity, owner);
      assert.equal(res.hits[0].segments[0].evidence[0].quote, owner + " owns M.");
      assert.equal(res.count, 1);
      const text = await post("query", { query: owner, k, at, semantic: "off" });
      assert.equal(text.retrieval.used, "lexical");
      assert.equal(text.hits[0].segments[0].value.entity, owner);
    }
  });
  console.log(
    "Standalone executable passed authentication, embedded 4.1.5, correction, restart, indexed identity search, inverse paths, historical evidence, cited answers and schema isolation checks.",
  );
} finally {
  if (dirname(dir) === root && dir.startsWith(join(root, "kg-smoke-")))
    await rm(dir, { recursive: true, force: true });
}
