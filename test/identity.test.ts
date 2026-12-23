import { expect, test } from "bun:test";
import { Graph } from "../src/graph";

const basic = ["public"];
const cleared = ["public", "restricted"];
const year = { from: "2026-01-01", to: "2027-01-01" };
const middle = { validFrom: "2026-04-01", validTo: "2026-07-01" };
const may = { at: "2026-05-15" };
const steps = [{ predicate: "employer", direction: "out" }];

function scenario(name: string, run: (g: Graph) => Promise<void>) {
  test(name, async () => {
    const g = await Graph.open({
      graph: "identity",
      endpoint: "mem://",
      model: "synthetic",
      dimensions: 2,
      allowedScopes: cleared,
      inference: { extract: async () => [], embed: async (texts) => texts.map(() => [1, 0.5]) },
    });
    try {
      await g.release({
        operation: "schema",
        base: 0,
        catalog: { mode: "fixed", predicates: [{ id: "employer", kind: "entity", cardinality: "one" }] },
      });
      await run(g);
    } finally {
      await g.close();
    }
  });
}

type Link = {
  entity: string;
  kind: "redirect" | "external" | "alias" | "type";
  target: string;
  namespace?: string;
  action?: "assert" | "replace" | "retract";
  validFrom?: string;
  validTo?: string;
};

function identify(g: Graph, base: number, links: Link[], scope = "public") {
  let text = "";
  const input = links.map((link) => {
    const start = text.length;
    text += [link.entity, link.kind, link.target].join(" ") + "\n";
    return { validFrom: year.from, ...link, start, end: text.length - 1 };
  });
  return g.identify(
    {
      operation: "identity-" + base,
      base,
      scope,
      links: input,
      source: { id: "mapping-" + base, revision: "1", family: "registry", text },
    },
    cleared,
  );
}

function employer(g: Graph, base: number, subject: string, entity: string) {
  const text = subject + " works at " + entity;
  return g.publish({
    operation: "fact-" + base,
    base,
    scope: "public",
    source: { id: "roster-" + base, revision: "1", family: "roster", text },
    claims: [
      {
        subject,
        predicate: "employer",
        value: { entity },
        validFrom: year.from,
        validTo: year.to,
        start: 0,
        end: text.length,
      },
    ],
  });
}

const redirect: Link = { entity: "person-a", kind: "redirect", target: "person-b" };
const byPerson = { predicate: "employer", subject: "person-b" };

scenario("restricted redirects resolve both endpoints only during their authorized interval", async (g) => {
  await employer(g, 1, "person-a", "org-x");
  const query = { ...year, predicate: "employer" };
  const original = await g.query(query, basic);
  const result = await identify(
    g,
    2,
    [
      { ...redirect, ...middle },
      { entity: "org-x", kind: "redirect", target: "org-y", ...middle },
    ],
    "restricted",
  );
  expect(result.k).toBe(3);
  expect((await g.query(query, basic)).hits).toEqual(original.hits);
  expect((await g.query({ ...query, k: 2 }, cleared)).hits).toEqual(original.hits);
  const visible = await g.query({ ...year, ...byPerson }, cleared);
  expect(visible.hits).toHaveLength(1);
  const [segment] = visible.hits[0]!.segments;
  expect(segment).toMatchObject({
    from: Date.parse(middle.validFrom),
    to: Date.parse(middle.validTo),
    version: { subject: "person-b", value: { entity: "org-y" } },
  });
  expect((await g.query({ ...byPerson, at: middle.validTo }, cleared)).count).toBe(0);
  expect((await g.query({ ...byPerson, ...may }, basic)).count).toBe(0);
  await g.embeddings.drain(64);
  for (const plan of ["exact", "dual"]) {
    const response = await g.query(
      { ...byPerson, ...may, plan, query: "roster", semantic: "strict" },
      cleared,
    );
    expect(response.hits.map((h) => h.fact)).toEqual([visible.hits[0]!.fact]);
  }
  const path = { ...may, start: "person-b", end: "org-y", steps };
  expect((await g.path(path, basic)).paths).toHaveLength(0);
  expect((await g.path(path, cleared)).paths[0]!.nodes).toEqual(["person-b", "org-y"]);
  expect((await g.path({ ...path, start: "person-a", end: "org-x" }, cleared)).paths).toHaveLength(1);

  const diff = { ...query, before: 2, after: 3 };
  expect((await g.diff(diff, basic)).count).toBe(0);
  const changed = await g.diff(diff, cleared);
  expect(changed.count).toBeGreaterThan(0);
  for (const change of changed.changes) {
    expect(change.from).toBe(Date.parse(middle.validFrom));
    expect(change.to).toBe(Date.parse(middle.validTo));
  }
});

scenario("merging subjects reopens slot competition and retracting restores independent facts", async (g) => {
  await employer(g, 1, "person-a", "org-x");
  await employer(g, 2, "person-b", "org-y");
  await identify(g, 3, [redirect]);
  const request = { ...may, ...byPerson };
  const tied = await g.query(request, basic);
  expect(tied.disputes).toHaveLength(2);
  expect(tied.hits).toHaveLength(2);
  expect((await g.query({ ...request, k: 3 }, basic)).disputes).toHaveLength(0);
  await identify(g, 4, [{ ...redirect, action: "retract" }]);
  const restored = await g.query(request, basic);
  expect(restored.disputes).toHaveLength(0);
  expect(restored.hits[0]!.segments[0]!.version.value).toEqual({ entity: "org-y" });
  expect((await g.query({ ...request, k: 4 }, basic)).disputes).toHaveLength(2);
  expect(
    (await g.query({ ...request, subject: "person-a" }, basic)).hits[0]!.segments[0]!.version.value,
  ).toEqual({ entity: "org-x" });
});

scenario("aliases can be ambiguous, filtered by type and resolved through external keys", async (g) => {
  await identify(g, 1, [
    { entity: "person-a", kind: "alias", target: "Alex" },
    { entity: "person-a", kind: "type", target: "Engineer" },
    { entity: "person-b", kind: "alias", target: "Alex" },
    { entity: "person-b", kind: "type", target: "Manager" },
    { entity: "person-a", kind: "external", namespace: "hr", target: "101" },
  ]);
  const mention = { ...may, mention: "Alex" };
  const [both] = (await g.resolveEntity(mention, basic)).windows;
  expect(both!.status).toBe("ambiguous");
  expect(both!.candidates.map((c) => c.entity).sort()).toEqual(["person-a", "person-b"]);
  const [typed] = (await g.resolveEntity({ ...mention, type: "Manager" }, basic)).windows;
  expect(typed!.status).toBe("resolved");
  expect(typed!.candidates.map((c) => c.entity)).toEqual(["person-b"]);
  const external = { ...may, external: { namespace: "hr", key: "101" } };
  expect((await g.resolveEntity({ ...external, k: 1 }, basic)).windows[0]!.status).toBe("unknown");
  expect((await g.resolveEntity(external, basic)).windows[0]!.candidates[0]!.entity).toBe("person-a");
  await identify(g, 2, [redirect], "restricted");
  expect((await g.resolveEntity(mention, basic)).windows[0]!.status).toBe("ambiguous");
  expect((await g.resolveEntity(mention, cleared)).windows[0]!.status).toBe("resolved");
  expect((await g.resolveEntity(external, cleared)).windows[0]!.candidates[0]!.entity).toBe("person-b");
});

scenario("an eligible directed neighbor disambiguates a name only for the shared interval", async (g) => {
  await identify(
    g,
    1,
    ["person-a", "person-b"].map((entity) => ({ entity, kind: "alias", target: "Jordan" })),
  );
  const text = "person-b works at Zenith";
  await g.publish({
    operation: "job",
    base: 2,
    scope: "restricted",
    source: { id: "work", revision: "1", family: "hr", text },
    claims: [
      {
        subject: "person-b",
        predicate: "employer",
        value: { entity: "Zenith" },
        ...middle,
        start: 0,
        end: text.length,
      },
    ],
  });
  const q = {
    ...year,
    mention: "Jordan",
    neighbor: { predicate: "employer", direction: "out", entity: "Zenith" },
  };
  expect((await g.resolveEntity(q, basic)).windows.map((w) => w.status)).toEqual(["unknown"]);
  expect((await g.resolveEntity({ ...q, k: 2 }, cleared)).windows.map((w) => w.status)).toEqual(["unknown"]);
  const joined = await g.resolveEntity(q, cleared);
  expect(joined.windows.map((w) => w.status)).toEqual(["unknown", "resolved", "unknown"]);
  expect(joined.windows[1]).toMatchObject({
    from: Date.parse(middle.validFrom),
    to: Date.parse(middle.validTo),
    candidates: [{ entity: "person-b", neighbor: { evidence: [{ quote: text }] } }],
  });
});

scenario("conflicting external keys and cyclic redirects fail without advancing the revision", async (g) => {
  const key: Link = { entity: "person-a", kind: "external", namespace: "hr", target: "101" };
  await identify(g, 1, [key]);
  await expect(identify(g, 2, [{ ...key, entity: "person-b" }])).rejects.toMatchObject({ status: 409 });
  expect((await g.catalog()).k).toBe(2);
  await identify(g, 2, [redirect]);
  await expect(identify(g, 3, [{ ...key, entity: "person-b", target: "202" }])).rejects.toMatchObject({
    status: 409,
  });
  await expect(
    identify(g, 3, [{ entity: "person-b", kind: "redirect", target: "person-a" }]),
  ).rejects.toMatchObject({ status: 409 });
  expect((await g.catalog()).k).toBe(3);
});
