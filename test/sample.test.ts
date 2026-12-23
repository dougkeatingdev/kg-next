import { expect, test } from "bun:test";
import { createSampleGraph } from "../src/sample";

test("sample lookups and cited answers follow the Q2 amendment", async () => {
  const graph = await createSampleGraph();
  try {
    const scopes = ["public"];
    const subject = "Machine M-104";
    const at = "2026-05-15";
    expect((await graph.catalog()).k).toBe(8);
    for (const [question, entity] of [
      ["Where is Machine M-104 located?", "North Plant"],
      ["Who does Maya Chen work for?", "Nova Systems"],
    ] as const) {
      const reply = await graph.ask({ question, at }, scopes);
      expect(reply.status).toBe("answered");
      expect(reply.citations[0]!.quote).toContain(entity);
    }
    for (const k of [7, 8]) {
      for (const [name, predicate, question, entity] of [
        [subject, "owner", "Who owns Machine M-104?", k === 7 ? "Atlas Corp" : "Birch Industries"],
        [subject, "location", "What is the location of Machine M-104?", "North Plant"],
        ["Maya Chen", "employer", "Who is the employer of Maya Chen?", "Nova Systems"],
      ] as const) {
        const { hits } = await graph.query({ subject: name, predicate, k, at }, scopes);
        expect(hits).toHaveLength(1);
        expect(hits[0]!.segments[0]!.version.value).toEqual({ entity });
        const reply = await graph.ask({ question, at, k }, scopes);
        expect(reply.answer).toContain(entity);
        expect(reply.citations[0]!.quote).toContain(entity);
      }
    }
    for (const [date, entity] of [
      ["2026-03-31", "Atlas Corp"],
      ["2026-04-01", "Birch Industries"],
      ["2026-07-01", "Atlas Corp"],
      ["2027-01-01", "Atlas Corp"],
    ] as const) {
      const { hits } = await graph.query({ subject, predicate: "owner", at: date }, scopes);
      expect(hits[0]!.segments[0]!.version.value).toEqual({ entity });
    }
  } finally {
    await graph.close();
  }
});
