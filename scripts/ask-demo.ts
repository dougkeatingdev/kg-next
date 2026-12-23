import assert from "node:assert/strict";
import { Graph } from "../src/graph";

const graph = await Graph.open({
  graph: "ask_demo",
  endpoint: "mem://",
  model: "offline",
  dimensions: 2,
  allowedScopes: [],
});
const scopes = ["public"];
const question =
  "Who was responsible for Project Atlas in March 2026 and which organization did they report to?";
async function ask(question: string, k?: number) {
  const response = await graph.ask({ question, k }, scopes);
  console.log("\n" + question);
  console.log("Revision", response.k, "·", response.status);
  console.log(response.answer);
  for (const citation of response.citations) {
    console.log(`[${citation.id}] ${citation.source} (rev ${citation.revision}) “${citation.quote}”`);
  }
  console.log(
    response.trace.reads.map((r) => r.route).join(" → "),
    "·",
    response.trace.ms,
    "ms ·",
    response.trace.modelCalls.length,
    "model calls",
  );
  return response;
}
try {
  await graph.release({
    base: 0,
    operation: "release",
    catalog: {
      mode: "fixed",
      predicates: ["responsible_for", "reports_to"].map((id) => ({ id, kind: "entity", cardinality: "one" })),
    },
  });
  const memo = "Avery is responsible for Project Atlas. Avery reports to Northstar.";
  await graph.publish({
    base: 1,
    operation: "register",
    scope: "public",
    source: { id: "march-roster", revision: "1", family: "roster", text: memo },
    claims: [
      {
        subject: "Avery",
        predicate: "responsible_for",
        value: { entity: "Project Atlas" },
        start: 0,
        end: memo.indexOf(".") + 1,
        validFrom: "2026-01-01",
      },
      {
        subject: "Avery",
        predicate: "reports_to",
        value: { entity: "Northstar" },
        start: memo.indexOf("Avery reports"),
        end: memo.length,
        validFrom: "2026-01-01",
      },
    ],
  });
  const correction = "Avery reports to Birch effective March 15.";
  await graph.publish({
    base: 2,
    operation: "correct",
    scope: "public",
    source: { id: "correction", revision: "1", family: "registry", text: correction },
    claims: [
      {
        subject: "Avery",
        predicate: "reports_to",
        value: { entity: "Birch" },
        start: 0,
        end: correction.length,
        action: "replace",
        validFrom: "2026-03-15",
      },
    ],
  });
  const before = await ask(question, 2);
  const after = await ask(question);
  assert.equal(before.status, "answered");
  assert(!before.answer.includes("Birch"));
  assert(after.answer.includes("Birch") && after.answer.includes("Northstar"));
  assert.equal((await ask("Who was responsible for Project Echo in March 2026?")).status, "insufficient");
  const challenge = "Avery reports to Nimbus effective March 15.";
  await graph.publish({
    base: 3,
    operation: "challenge",
    scope: "public",
    source: { id: "competing-roster", revision: "1", family: "roster", text: challenge },
    claims: [
      {
        subject: "Avery",
        predicate: "reports_to",
        value: { entity: "Nimbus" },
        start: 0,
        end: challenge.length,
        validFrom: "2026-03-15",
      },
    ],
  });
  assert.equal((await ask(question.replace("in March 2026", "on 2026-03-20"))).status, "conflict");
} finally {
  await graph.close();
}
