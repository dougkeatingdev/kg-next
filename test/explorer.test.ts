import { expect, test } from "bun:test";
import { explorer } from "../src/explorer";
import { filterFacts, network, prompts, unpack, type Result } from "../web/model";

test("the public explorer only exposes its isolated sample and never authenticates a live request", async () => {
  const calls: string[] = [];
  const site = explorer(
    { "/": "explorer", "/explorer.js": "js", "/explorer.css": "css" },
    async (request) => {
      calls.push(new URL(request.url).pathname);
      expect(request.headers.has("Authorization")).toBe(false);
      return new Response(null, { status: 401 });
    },
  );
  const get = (path: string) => site.fetch(new Request("http://localhost" + path));
  const post = (path: string, body: object = {}) =>
    site.fetch(
      new Request("http://localhost" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  try {
    expect(await (await get("/")).text()).toBe("explorer");
    expect((await get("/explorer.js")).headers.get("Content-Type")).toContain("javascript");
    expect((await get("/explorer.css")).headers.get("Content-Type")).toContain("css");
    for (const path of ["/v1/query", "/v1/ask", "/sample/publish", "/sample/../v1/catalog"]) {
      expect((await post(path)).status).toBe(401);
    }
    expect((await get("/data/admin-token")).status).toBe(401);
    expect(calls).toEqual(["/v1/query", "/v1/ask", "/sample/publish", "/v1/catalog", "/data/admin-token"]);
    const at = "2026-05-15";
    const [current, earlier] = await Promise.all([
      post("/sample/query", { at }),
      post("/sample/ask", { at, k: 7, question: "Who owns Machine M-104?" }),
    ]);
    expect(current.status).toBe(200);
    const result = (await current.json()) as Result;
    expect(result.k).toBe(8);
    const facts = unpack(result);
    const { ids, links, limited } = network(facts);
    expect(ids).toHaveLength(11);
    expect(links).toHaveLength(14);
    expect(limited).toBe(false);
    expect(facts).toHaveLength(17);
    expect(links.find((l) => l.fact.predicate === "owner")?.target).toBe("Birch Industries");
    expect(((await earlier.json()) as { answer: string }).answer).toContain("Atlas Corp");
    expect(prompts(facts, true)).toHaveLength(3);
    expect(filterFacts(facts, "maya chen", new Set(["employer"]), true)).toHaveLength(2);
    const scalar = filterFacts(facts, "CNC-5000", new Set(), true);
    expect(network(scalar)).toEqual({ ids: ["Machine M-104"], links: [], limited: false });
    const large = Array.from({ length: 100 }, (_, i) => ({ ...scalar[0]!, subject: "subject-" + i }));
    expect(network(large).limited).toBe(true);
    expect(network(large).ids).toHaveLength(60);
  } finally {
    await site.close();
  }
});
