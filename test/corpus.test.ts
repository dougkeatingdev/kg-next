import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { compact, materialize, measure, memoryCase, musicCase } from "../scripts/corpus";
import { openDatabase } from "../src/database";
import { Documents } from "../src/ingestion";
import { claimPublisher } from "../src/publication";
import { Graph } from "../src/graph";
import { emergeCases, updateCoverage } from "../scripts/emerge";

const longText = "some background information ".repeat(8);
function chat() {
  return {
    question_id: "abc",
    question_type: "single-session-user",
    question_date: "2023/04/10 (Mon) 13:00",
    question: "How many did I buy?",
    answer: 0,
    answer_session_ids: ["answer_secret"],
    haystack_session_ids: ["later", "answer_secret", "old", "future"],
    haystack_dates: ["12:00", "11:00", "10:00", "13:01"].map((t) => "2023/04/10 (Mon) " + t),
    haystack_sessions: [
      [{ role: "user", content: "later " + longText }],
      [
        { role: "user", content: "I bought zero. 🛒", has_answer: true },
        { role: "assistant", content: "Understood." },
      ],
      [{ role: "assistant", content: "old " + longText }],
      [{ role: "user", content: "future " + longText }],
    ],
  };
}

test("preserves complete dated sessions, zero answers and UTF-16 offsets without exposing labels", () => {
  const c = memoryCase(chat());
  const { document, question, gold } = materialize(c, compact(c)!);
  expect(question.request.at).toBe("2023-04-10");
  expect(question.request.semantic).toBe("off");
  expect(question.ask.useModel).toBe(false);
  expect(gold.answer).toBe(0);
  expect(gold.sections.map((s) => s.index)).toEqual([2, 1, 0]);
  const ref = gold.sections[1]!;
  expect(document.source.text.slice(ref.start, ref.end)).toBe(
    "2023/04/10 (Mon) 11:00\nuser: I bought zero. 🛒\nassistant: Understood.",
  );
  expect(ref.turns).toEqual([0]);
  expect(JSON.stringify([document, question])).not.toMatch(/answer_secret|has_answer|future|reference/);
  expect(document.source.text).not.toContain(c.question);
});

test("skips future or ambiguous evidence and keeps cited abstention context even with no answer turns", () => {
  const row = chat();
  row.haystack_dates[1] = "2023/04/10 (Mon) 13:02";
  expect(compact(memoryCase(row))).toBeUndefined();
  const dup = chat();
  dup.haystack_session_ids[0] = "answer_secret";
  expect(compact(memoryCase(dup))).toBeUndefined();
  const absent = chat();
  absent.haystack_sessions[1]![0]!.has_answer = false;
  expect(compact(memoryCase(absent))).toBeUndefined();
  absent.question_id += "_abs";
  const c = memoryCase(absent);
  const { document, gold } = materialize(c, compact(c)!);
  expect(gold.abstain).toBe(true);
  expect(document.source.text).toContain("I bought zero.");
  expect(document.scope).not.toContain("_abs");
});

test("keeps both hops and three distractors with the original paragraph numbers", async () => {
  const c = musicCase({
    id: "2hop__1_2",
    question: "What city?",
    answer: "Chicago",
    answer_aliases: ["CHI"],
    answerable: true,
    question_decomposition: [
      { id: 1, question: "intermediate", answer: "A", paragraph_support_idx: 9 },
      { id: 2, question: "#1 city", answer: "Chicago", paragraph_support_idx: 0 },
    ],
    paragraphs: [0, 1, 2, 3, 4, 9].map((idx) => ({
      idx,
      title: "Place " + idx,
      paragraph_text: idx === 0 ? "Chicago" : idx === 9 ? "A" : longText,
      is_supporting: idx === 0 || idx === 9,
    })),
  });
  const { document, gold } = materialize(c, compact(c)!);
  expect(gold.sections).toHaveLength(5);
  expect(gold.sections.filter((s) => s.reference).map((s) => s.index)).toEqual([0, 9]);
  expect(gold.aliases).toEqual(["CHI"]);
  expect(document.source.text).not.toContain("intermediate");
  expect(await measure("x".repeat(12_001))).toEqual({ calls: 2, chars: 12_001, inputChars: 12_513 });
});

// The source datasets and generated outputs are local. Exercise the built corpus when present.
const root = "data/mixed-corpus/";
test.skipIf(!existsSync(root + "expanded/manifest.json"))(
  "all three tiers share extraction work and identify new confirmation cases",
  async () => {
    const read = (path: string) => readFileSync(root + path, "utf8");
    for (const file of ["documents.jsonl", "questions.jsonl", "gold.jsonl",
      "updates/seeds.jsonl", "updates/documents.jsonl", "updates/gold.jsonl"]) {
      expect(read("core/" + file).startsWith(read("smoke/" + file))).toBe(true);
      expect(read("expanded/" + file).startsWith(read("core/" + file))).toBe(true);
    }
    const rows = read("expanded/documents.jsonl")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const manifest = JSON.parse(read("core/manifest.json"));
    const smoke = JSON.parse(read("smoke/manifest.json"));
    const expanded = JSON.parse(read("expanded/manifest.json"));
    expect(rows).toHaveLength(68);
    expect(manifest.cases).toHaveLength(40);
    expect(expanded.cases.slice(0, 40)).toEqual(manifest.cases);
    expect(expanded.updates.slice(0, 8)).toEqual(manifest.updates);
    expect(expanded.coverage).toHaveLength(12);
    expect(expanded.coverage.every((t: { answerable: number }) => t.answerable === 5)).toBe(true);
    expect(expanded.summary.abstentions).toBe(8);
    expect(expanded.summary.updatePassages).toBe(12);
    expect(expanded.confirmation.questionScopes).toEqual(rows.slice(40).map(r => r.scope));
    expect(expanded.confirmation.updateScopes).toEqual(
      expanded.updates.slice(8).map((r: { scope: string }) => r.scope));
    expect(expanded.confirmation.additionalCalls).toBe(expanded.summary.combined.calls - manifest.summary.combined.calls);
    const seen = new Set<string>();
    const shared = [];
    for (const [i, line] of read("expanded/gold.jsonl").trim().split("\n").entries()) {
      const gold = JSON.parse(line);
      expect(gold.scope).toBe(rows[i].scope);
      const repeats = [];
      for (const section of gold.sections) {
        if (!section.reference) continue;
        const key = section.session?.replace(/_abs$/, "") ?? rows[i].source.text.slice(section.start, section.end);
        if (seen.has(key)) repeats.push(section.index);
        seen.add(key);
      }
      if (repeats.length) {
        expect(i).toBeGreaterThanOrEqual(40);
        expect(gold.type).toBe("4hop2");
        expect(repeats).toHaveLength(1);
        expect(repeats).not.toContain(gold.decomposition.at(-1).paragraph_support_idx);
        shared.push(gold.scope);
      }
    }
    expect(expanded.confirmation.sharedBridgeScopes).toEqual(shared);
    expect(smoke.cases).toHaveLength(13);
    expect(manifest.coverage).toHaveLength(12);
    expect(manifest.coverage.every((t: { answerable: number }) => t.answerable === 3)).toBe(true);
    expect(manifest.summary.abstentions).toBe(4);
    const db = await openDatabase("corpus_test", "mem://");
    try {
      let calls = 0;
      const documents = new Documents(
        db,
        {
          documentScopes: rows.map((r) => r.scope),
          inference: {
            extract: async () => {
              calls++;
              return [];
            },
            embed: async () => {
              throw new Error("unexpected embedding");
            },
          },
        },
        new Set(),
        await claimPublisher(db, "fixture"),
      );
      for (const run of [smoke, manifest, expanded]) {
        for (const [i, item] of run.cases.entries()) {
          const stage = await documents.stage(rows[i], [item.scope]);
          expect(stage.failures).toHaveLength(0);
          expect(stage.chunks).toBe(item.calls);
        }
        expect(calls).toBe(run.summary.compact.calls);
      }
    } finally {
      await db.close();
    }
  },
);

test("EMERGE initializes only existing entities and facts, then stages one passage per graph", async () => {
  const core = emergeCases(readFileSync("benchmarks/emerge-sample.jsonl", "utf8"));
  const rows = [...core, ...emergeCases(readFileSync("benchmarks/emerge-expanded.jsonl", "utf8"))];
  expect(new Set(rows.map(r => r.seed.snapshot)).size).toBe(7);
  expect(updateCoverage(rows.slice(0, 2)).every(r => r.passages >= 1)).toBe(true);
  expect(updateCoverage(core).map(r => r.passages)).toEqual([3, 3, 3, 3, 3]);
  expect(updateCoverage(rows).map(r => r.passages)).toEqual([6, 5, 5, 5, 5]);
  let calls = 0;
  for (const { seed, document, gold } of rows) {
    const scopes = [seed.scope];
    const graph = await Graph.open({
      graph: "emerge_test", endpoint: "mem://", model: "fixture", dimensions: 2,
      allowedScopes: [], documentScopes: scopes,
      inference: { extract: async () => { calls++; return []; }, embed: async () => [] },
    });
    try {
      await graph.release(seed.release);
      await graph.identify(seed.identify, scopes);
      if (seed.publish) await graph.publish(seed.publish);
      const { hits } = await graph.query({ at: seed.snapshot }, scopes);
      expect(hits).toHaveLength(gold.targets.filter(t => ["Exists", "Deprecate"].includes(t.operation)).length);
      for (const { operation, triple: [head, predicate, tail] } of gold.targets) {
        const present = seed.publish?.claims.some(c => c.subject === head && c.predicate === predicate &&
          "entity" in c.value && c.value.entity === tail) ?? false;
        expect(present).toBe(["Exists", "Deprecate"].includes(operation));
        expect(seed.identify.links.some(l => l.entity === head)).toBe(!["Mint+Add", "Infer"].includes(operation));
        expect(seed.identify.links.some(l => l.entity === tail)).toBe(true);
      }
      const draft = await graph.stageDocument(document, scopes);
      expect(draft.failures).toHaveLength(0);
      expect((await graph.stageDocument(document, scopes)).stage).toBe(draft.stage);
    } finally {
      await graph.close();
    }
  }
  expect(calls).toBe(12);
});
