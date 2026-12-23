import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { Graph } from "../src/graph";
import { api } from "../src/http";

test("HTTP retrieval scopes each proof and replays follow-ups at the reader snapshot", async () => {
  const admin = randomUUID(),
    reader = randomUUID(),
    readersFile = "test/.grants-" + randomUUID() + ".json";
  const at = "2026-05-01",
    validFrom = "2026-01-01";
  const g = await Graph.open({
    graph: "retrieval_http",
    endpoint: "mem://",
    model: "offline",
    dimensions: 2,
    allowedScopes: [],
    askScopes: ["public"],
    documentScopes: ["public"],
    inference: {
      embed: async () => [],
      extract: async (text) => [
        {
          subject: "Beta",
          predicate: "owner",
          value: { entity: "Gamma" },
          start: 0,
          end: text.length,
          quote: text,
          validFrom,
          validTo: null,
          negative: false,
        },
      ],
    },
  });
  try {
    await Bun.write(
      readersFile,
      JSON.stringify([
        { tokenHash: createHash("sha256").update(reader).digest("hex"), scopes: ["public"], epoch: 1 },
      ]),
    );
    const handle = api(g, { admin, readersFile });
    async function post(route: string, body: object, token = reader, status = 200) {
      const response = await handle(
        new Request("http://localhost/v1/" + route, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
            "X-KG-Scopes": "public,private",
          },
          body: JSON.stringify(body),
        }),
      );
      const raw = await response.text();
      expect(response.status, raw).toBe(status);
      if (token === reader && status === 200) {
        expect(raw).not.toMatch(
          /private|Hidden|Reviewer|"(?:stage|reviewer|document|visited|retrieval|trace|k|catalog|knownFrom|knownTo|version)":/,
        );
        expect(raw).toContain('"snapshot":');
      }
      return JSON.parse(raw);
    }
    const source = (id: string, text: string) => ({ id, text, revision: "1", family: "fixture" });
    async function edge(base: number, subject: string, predicate: string, entity: string, scope = "public") {
      const text = [subject, predicate, entity].join(" ");
      await post(
        "publish",
        {
          base,
          scope,
          operation: "op" + base,
          source: source("s" + base, text),
          claims: [
            {
              subject,
              predicate,
              value: { entity },
              validFrom,
              start: 0,
              end: text.length,
              action: base === 6 ? "replace" : "assert",
            },
          ],
        },
        admin,
      );
    }
    await post(
      "catalog",
      {
        operation: "schema",
        base: 0,
        catalog: {
          mode: "learned",
          predicates: [
            { id: "owner", kind: "entity", cardinality: "one" },
            { id: "member", kind: "entity", cardinality: "set" },
          ],
        },
      },
      admin,
    );
    await edge(1, "Alpha", "owner", "Beta");
    const { stage } = await post(
      "documents/stage",
      { operation: "draft", scope: "public", source: source("notice", "Beta owner Gamma"), validFrom },
      admin,
    );
    await post("documents/commit", { stage, operation: "approve", base: 2, reviewer: "Reviewer" }, admin);
    await edge(3, "Alpha", "member", "Gamma", "private");
    await edge(4, "Beta", "member", "Hidden", "private");
    await edge(5, "Other", "legacy_owner", "Name");
    const crosswalk = {
      scope: "public",
      action: "preview",
      snapshot: 6,
      plan: { predicate: "legacy_owner", rules: [{ target: "owner" }] },
    };
    await post("schema/crosswalk", crosswalk, reader, 403);
    expect((await post("schema/crosswalk", crosswalk, admin)).total).toBe(1);
    const route = { start: "Alpha", end: "Gamma", at, maxHops: 2 };
    expect((await post("paths", route, admin)).paths[0].nodes).toEqual(["Alpha", "Gamma"]);
    const shortest = await post("paths", route);
    const query = { query: "Alpha", semantic: "off", at, expand: { hops: 1 } };
    const expanded = await post("query", query);
    for (const path of [shortest.paths[0], expanded.expansion.paths[0]]) {
      expect(path.nodes).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(path.edges[1]).toMatchObject({
        scope: "public",
        subject: "Beta",
        predicate: "owner",
        value: { entity: "Gamma" },
        evidence: [{ quote: "Beta owner Gamma", start: 0, end: 16 }],
      });
    }
    const privileged = await post("paths", { ...route, allow: ["owner"] }, admin);
    expect(privileged.paths[0].edges[1].evidence[0].document.reviewer).toBe("Reviewer");
    const context = {
      question: "What about on 2026-05-01?",
      context: { entity: "Beta", predicate: "owner", at },
    };
    const timeline = {
      question: "Timeline of the owner of Beta",
      analytics: { kind: "timeline", entity: "Beta", predicate: "owner" },
    };
    await edge(6, "Beta", "owner", "Delta");
    for (const ask of [context, timeline]) {
      const prior = await post("ask", { ...ask, snapshot: shortest.snapshot });
      expect(prior.citations[0].quote).toBe("Beta owner Gamma");
      expect((await post("ask", ask)).citations[0].quote).toBe("Beta owner Delta");
    }
    await post("ask", { ...context, decision: "gate" }, reader, 503);
  } finally {
    await g.close();
    await unlink(readersFile);
  }
});
