import { Graph, proof } from "../src/graph";

const graph = await Graph.open({
  graph: "demo",
  endpoint: "mem://",
  dimensions: 1024,
  model: "offline",
  allowedScopes: [],
});
try {
  const scope = "public";
  const scopes = [scope];
  await graph.release({
    operation: "release-1",
    base: 0,
    catalog: {
      mode: "seeded",
      predicates: [{ id: "owner", kind: "entity", cardinality: "one", aliases: ["owned by"] }],
    },
  });
  for (const [i, entity] of ["Atlas", "Birch"].entries()) {
    const text = entity + " owns M.";
    await graph.publish({
      operation: "source-" + i,
      base: i + 1,
      scope,
      source: { id: "register", revision: String(i + 1), family: "asset register", text },
      claims: [
        {
          subject: "M",
          predicate: "owned by",
          value: { entity },
          action: "replace",
          start: 0,
          end: text.length,
          validFrom: i ? "2026-04-01" : "2026-01-01",
          validTo: i ? "2026-07-01" : "2027-01-01",
        },
      ],
    });
  }
  const year = { subject: "M", predicate: "owner", from: "2026-01-01", to: "2027-01-01" };
  const date = (value: number) => new Date(value).toISOString().slice(0, 10);
  for (const k of [2, 3]) {
    const response = await graph.query({ ...year, k }, scopes);
    console.log("Owner of M at knowledge revision", k);
    const rows = response.hits.flatMap((h) => h.segments.map(proof)).sort((a, b) => a.from - b.from);
    console.table(
      rows.map((row) => ({
        start: date(row.from),
        endExclusive: date(row.to),
        owner: "entity" in row.value ? row.value.entity : "",
        quote: row.evidence[0]!.quote,
        sourceRevision: row.evidence[0]!.revision,
      })),
    );
  }
  const delta = await graph.diff({ ...year, before: 2, after: 3 }, scopes);
  console.log(
    "Changed periods",
    delta.changes.map((c) => [date(c.from), date(c.to)]),
  );
} finally {
  await graph.close();
}
