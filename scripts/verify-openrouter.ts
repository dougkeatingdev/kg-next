import { environment } from "../src/config";
import { Graph } from "../src/graph";

const { graph } = await environment();
if (!graph.inference) throw new Error("Set OPENROUTER_API_KEY in .env");
const checkAlignment = Bun.argv.includes("--alignment");
if (checkAlignment && !graph.alignmentScopes?.includes("public"))
  throw new Error("Set KG_ALIGNMENT_SCOPES=public to run the optional alignment check");
const db = await Graph.open({
  ...graph,
  endpoint: "mem://",
  graph: "provider_check",
  allowedScopes: ["public"],
  removalsFile: undefined,
});
const text = "Atlas owns machine M.";
try {
  const vectors = await graph.inference.embed([text]);
  console.log("Embedding response validated (" + vectors[0]!.length + " dimensions)");
  const proposals = (await db.extract(text)).proposals;
  if (!proposals.length) throw new Error("No grounded proposal returned");
  console.log("Mastra extraction returned grounded proposals:", proposals.length);
  await db.release({
    operation: "schema",
    base: 0,
    catalog: {
      mode: checkAlignment ? "seeded" : "fixed",
      predicates: [{ id: "owner", kind: "entity", cardinality: "one" }],
    },
  });
  await db.publish({
    operation: "example",
    base: 1,
    scope: "public",
    source: { id: "reg", revision: "1", family: "test", text },
    claims: [
      {
        subject: "M",
        predicate: "owner",
        value: { entity: "Atlas" },
        validFrom: "2026-01-01",
        start: 0,
        end: text.length,
      },
    ],
  });
  if ((await db.embeddings.drain()) !== 1) throw new Error("Embedding worker did not complete");
  for (const [plan, expected] of [
    ["dual", "hnsw"],
    ["history", "diskann"],
  ] as const) {
    const result = await db.query(
      { query: "Who holds title to the machine?", at: "2026-05-15", semantic: "strict", plan },
      ["public"],
    );
    if (
      !result.semanticUsed ||
      result.hits.length !== 1 ||
      result.retrieval.used !== expected ||
      result.hits[0]!.segments[0]!.version.evidence[0]!.quote !== text
    )
      throw new Error("Native semantic search failed");
    console.log("Verified native retrieval and evidence", expected);
  }
  if (checkAlignment) {
    await db.publish({
      operation: "draft",
      base: 2,
      scope: "public",
      source: { id: "draft", revision: "1", family: "test", text },
      claims: [
        {
          subject: "M",
          predicate: "OWNER",
          value: { entity: "Atlas" },
          validFrom: "2026-01-01",
          start: 0,
          end: text.length,
        },
      ],
    });
    const advice = await db.align({ predicate: "OWNER", useEmbeddings: true, useModel: true }, ["public"]);
    if (
      !("decision" in advice) ||
      advice.semantic?.[0]?.id !== "owner" ||
      advice.decision?.relation !== "equivalent" ||
      advice.decision.target !== "owner" ||
      (await db.catalog()).k !== 3
    )
      throw new Error("Advisory schema alignment failed");
    console.log("Verified definition embeddings and advisory Mastra alignment.");
  }
  console.log("OpenRouter to embedded SurrealDB integration passed.");
} catch (error) {
  const cause = error as { code?: string; message?: string };
  const safe = cause.message?.match(
    /^(OpenRouter embeddings HTTP \d+|Advisory schema alignment failed)$/,
  )?.[0];
  console.error(
    "OpenRouter check failed.",
    safe ?? cause.code ?? "Check the configured models and account access.",
  );
  process.exitCode = 1;
} finally {
  await db.close();
}
