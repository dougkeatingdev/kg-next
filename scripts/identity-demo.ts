import assert from "node:assert/strict";
import { Graph, proof } from "../src/graph";

const scope = "public",
  scopes = [scope],
  validFrom = "2026-01-01";
const quote = "Avery works for Northstar.";
const source = (id: string, text: string) => ({ id, revision: "1", family: "directory", text });
const graph = await Graph.open({
  graph: "identity_demo",
  endpoint: "mem://",
  model: "offline",
  dimensions: 2,
  allowedScopes: [],
  documentScopes: scopes,
  inference: {
    embed: async () => [],
    extract: async (text) => {
      assert.equal(text, quote);
      return [
        {
          subject: "Avery",
          predicate: "employer",
          value: { entity: "Northstar" },
          negative: false,
          validFrom: null,
          validTo: null,
          quote,
          start: 0,
          end: quote.length,
        },
      ];
    },
  },
});
try {
  await graph.release({
    operation: "catalog",
    base: 0,
    catalog: {
      mode: "fixed",
      predicates: ["employer", "located_in"].map((id) => ({ id, kind: "entity", cardinality: "one" })),
    },
  });
  const names = "Avery is the short name used by person-1 and person-2.";
  await graph.identify(
    {
      operation: "names",
      base: 1,
      scope,
      source: source("names", names),
      links: ["person-1", "person-2"].map((entity) => ({
        entity,
        kind: "alias",
        target: "Avery",
        validFrom,
        start: 0,
        end: names.length,
      })),
    },
    scopes,
  );
  const intake = await graph.ingestDocument(
    { operation: "intake", scope, source: source("notice", quote), validFrom },
    scopes,
  );
  assert.equal(intake.status, "review");
  assert.deepEqual(intake.bindings[0]?.candidates, ["person-1", "person-2"]);
  console.log("Avery needs review. Candidates are", intake.bindings[0]!.candidates.join(" and "));
  const { stage, base } = intake.draft;
  const commit = await graph.commitDocument(
    {
      stage,
      base,
      operation: "confirm",
      reviewer: "demo-editor",
      selections: [{ index: 0, subjectId: "person-1" }],
    },
    scopes,
  );
  const location = "org-7 is located in Chicago.";
  const prior = await graph.publish({
    operation: "location",
    base: commit.k,
    scope,
    source: source("address", location),
    claims: [
      {
        subject: "org-7",
        predicate: "located_in",
        value: { entity: "Chicago" },
        validFrom,
        start: 0,
        end: location.length,
      },
    ],
  });
  const path = {
    start: "person-1",
    end: "Chicago",
    from: validFrom,
    to: "2027-01-01",
    steps: ["employer", "located_in"].map((predicate) => ({ predicate, direction: "out" })),
  };
  const redirect = async (action: "assert" | "retract", base: number) => {
    const text =
      action === "assert" ? "Northstar is org-7 for Q2." : "Withdraw the Northstar mapping for Q2.";
    return graph.identify(
      {
        operation: action,
        base,
        scope,
        source: source(action, text),
        links: [
          {
            action,
            kind: "redirect",
            entity: "Northstar",
            target: "org-7",
            validFrom: "2026-04-01",
            validTo: "2026-07-01",
            start: 0,
            end: text.length,
          },
        ],
      },
      scopes,
    );
  };
  assert.equal((await graph.path(path, scopes)).paths.length, 0);
  const active = await redirect("assert", prior.k);
  const withdrawn = await redirect("retract", active.k);
  assert.equal((await graph.path(path, scopes)).paths.length, 0);
  const historical = await graph.path({ ...path, k: active.k }, scopes);
  assert.equal(historical.paths.length, 1);
  const match = historical.paths[0]!;
  assert.equal(match.from, Date.parse("2026-04-01"));
  assert.equal(match.to, Date.parse("2026-07-01"));
  const edge = proof(match.edges[0]!);
  assert.equal(edge.evidence[0]?.document?.subjectMention, "Avery");
  console.log(
    "At revision",
    active.k,
    match.nodes.join(" → "),
    new Date(match.from).toISOString().slice(0, 10),
    "to",
    new Date(match.to).toISOString().slice(0, 10),
    "(exclusive)",
  );
  console.log("Source evidence", edge.evidence[0]!.quote);
  console.log("Identity evidence", edge.identity!.links[0]!.evidence[0]!.quote);
  console.log("At revision", withdrawn.k, "the redirect is withdrawn and the path is absent.");
} finally {
  await graph.close();
}
