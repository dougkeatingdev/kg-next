import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AskModel } from "../src/ask-contracts";
import { Graph } from "../src/graph";
import { api } from "../src/http";

const question = { question: "Who owns M?", at: "2026-05-15" };
const usage = { inputTokens: 1, outputTokens: 1, costUsd: null };

type Payload = {
  status: string;
  answer: string;
  citations: object[];
  snapshot?: string;
};

async function fixture() {
  const reader = randomUUID(),
    other = randomUUID(),
    cleared = randomUUID(),
    admin = randomUUID();
  const readersFile = join(tmpdir(), "kg-ask-" + randomUUID() + ".json");
  function grant(token: string, scopes: string[], epoch = 1) {
    return { tokenHash: createHash("sha256").update(token).digest("hex"), scopes, epoch };
  }
  async function configure(revoke = false) {
    await Bun.write(
      readersFile,
      JSON.stringify([
        grant(reader, revoke ? ["unrelated"] : ["public"], revoke ? 2 : 1),
        grant(other, ["public"]),
        grant(cleared, ["public", "restricted"]),
      ]),
    );
  }
  const calls = { plans: 0, synthesis: 0, revokeDuringPlan: false, presented: [] as string[] };
  const askModel: AskModel = {
    async plan() {
      calls.plans++;
      if (calls.revokeDuringPlan) await configure(true);
      return {
        output: {
          intent: "lookup",
          mention: "M",
          steps: [{ predicate: "owner", direction: "out" }],
          terms: [],
          at: null,
          from: null,
          to: null,
          asOf: null,
        },
        usage,
      };
    },
    async synthesize({ candidates }) {
      calls.synthesis++;
      calls.presented.push(...candidates.map((c) => c.text));
      return { output: { decision: "answer", ids: [candidates[0]!.id] }, usage };
    },
  };
  const graph = await Graph.open({
    graph: "ask_http",
    endpoint: "mem://",
    model: "fixture",
    dimensions: 2,
    allowedScopes: [],
    askScopes: ["public"],
    askModel,
  });
  const handle = api(graph, { admin, readersFile });
  const ask = (token: string, options: object = {}, scopes = "public,restricted") =>
    handle(
      new Request("http://localhost/v1/ask", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
          "X-KG-Scopes": scopes,
        },
        body: JSON.stringify({ ...question, ...options }),
      }),
    );
  async function publish(base: number, scope: string, entity: string, authority: number) {
    const text = entity + " owns M.";
    await graph.publish({
      operation: "claim-" + base,
      base,
      scope,
      authority,
      source: { id: "notice-" + entity, family: "fixture", revision: "1", text },
      claims: [
        {
          subject: "M",
          predicate: "owner",
          value: { entity },
          action: "replace",
          validFrom: "2026-01-01",
          start: 0,
          end: text.length,
        },
      ],
    });
  }
  async function close() {
    try {
      await graph.close();
    } finally {
      await unlink(readersFile).catch(() => {});
    }
  }
  try {
    await configure();
    await graph.release({
      base: 0,
      operation: "schema",
      catalog: { mode: "fixed", predicates: [{ id: "owner", kind: "entity", cardinality: "one" }] },
    });
    await publish(1, "public", "Atlas", 1);
    await publish(2, "restricted", "SecretCo", 10);
    return { ask, reader, other, cleared, admin, calls, publish, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function publicAnswer(response: Response, owner: string) {
  expect(response.status).toBe(200);
  const payload = (await response.json()) as Payload;
  expect(payload.status).toBe("answered");
  expect(payload.answer).toContain(owner);
  expect(payload.citations.length).toBeGreaterThan(0);
  expect(JSON.stringify(payload.citations)).toContain(owner + " owns M.");
  expect(JSON.stringify(payload)).not.toContain("SecretCo");
  expect(JSON.stringify(payload)).not.toContain("restricted");
  for (const field of ["trace", "k", "catalog", "uncertainty"]) expect(payload).not.toHaveProperty(field);
  expect(payload.snapshot).toEqual(expect.any(String));
  return payload;
}

test("ask readers replay only their authorized snapshot despite a correction or broader header", async () => {
  const f = await fixture();
  try {
    const initial = await publicAnswer(await f.ask(f.reader), "Atlas");
    const privileged = await f.ask(f.admin);
    expect(privileged.status).toBe(200);
    expect(await privileged.json()).toMatchObject({
      status: "answered",
      k: 3,
      answer: expect.stringContaining("SecretCo"),
    });
    expect((await f.ask(f.reader, { k: 2 })).status).toBe(403);
    expect((await f.ask(f.reader, { asOf: "2026-05-12T00:00:00Z" })).status).toBe(403);
    await f.publish(3, "public", "Birch", 2);
    await publicAnswer(await f.ask(f.reader), "Birch");
    const snapshot = { snapshot: initial.snapshot };
    const replay = await publicAnswer(await f.ask(f.reader, snapshot), "Atlas");
    expect(replay.answer).toBe(initial.answer);
    expect(replay.citations).toEqual(initial.citations);
    expect((await f.ask(f.other, snapshot)).status).toBe(400);
    expect(f.calls.plans).toBe(0);
    expect(f.calls.synthesis).toBe(0);
  } finally {
    await f.close();
  }
});

test("ask model opt-in checks the entire grant before planning and discloses only authorized candidates", async () => {
  const f = await fixture();
  try {
    const model = { useModel: true };
    expect((await f.ask(f.cleared, model, "public")).status).toBe(403);
    expect((await f.ask(f.admin, model)).status).toBe(403);
    expect(f.calls.plans).toBe(0);
    expect(f.calls.synthesis).toBe(0);
    await publicAnswer(await f.ask(f.reader, model), "Atlas");
    expect(f.calls.plans).toBe(1);
    expect(f.calls.synthesis).toBe(1);
    expect(f.calls.presented.join(" ")).toContain("Atlas");
    expect(f.calls.presented.join(" ")).not.toContain("SecretCo");
  } finally {
    await f.close();
  }
});

test("revoking public access during ask planning prevents synthesis and disclosure", async () => {
  const f = await fixture();
  try {
    f.calls.revokeDuringPlan = true;
    const denied = await f.ask(f.reader, { useModel: true });
    expect(denied.status).toBe(403);
    expect(f.calls.plans).toBe(1);
    expect(f.calls.synthesis).toBe(0);
    const body = await denied.text();
    expect(body).not.toContain("Atlas");
    expect(body).not.toContain("SecretCo");
    expect(body).not.toContain("snapshot");
  } finally {
    await f.close();
  }
});
