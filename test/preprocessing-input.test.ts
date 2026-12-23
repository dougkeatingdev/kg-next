import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emergeCases } from "../scripts/emerge";
import { loadTier, tiers } from "../scripts/preprocessing/input";

const text = "  café\r\n🌊\n";
const qa = {
  scope: "qa",
  operation: "stage",
  source: { id: "doc", family: "qa", text, revision: createHash("sha256").update(text).digest("hex") },
};
const updates = emergeCases(
  ["x-triples", "e-triples"]
    .map((id) =>
      JSON.stringify({
        id,
        date: "2021-01-02T00:00:00Z",
        title: "A",
        passage: "A knows B.",
        revision: 1,
        targets: [[id, ["Q1", "P1", "Q2"], ["A", "knows", "B"], null, null]],
      }),
    )
    .join("\n"),
);
const first = updates[0]!;
const second = updates[1]!;
let root: string;
function write(file: string, ...rows: unknown[]) {
  writeFileSync(join(root, "smoke", file + ".jsonl"), rows.map((row) => JSON.stringify(row)).join("\r\n"));
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kg-input-"));
  mkdirSync(join(root, "smoke", "updates"), { recursive: true });
  write("documents", qa);
  write("updates/documents", first.document, second.document);
  write("updates/seeds", second.seed, first.seed);
});
afterEach(() => rmSync(root, { recursive: true }));

test("only staging inputs are needed, preserving exact text and document order across shuffled seeds", async () => {
  const cases = await loadTier("smoke", root);
  expect(cases.map((c) => c.request.scope)).toEqual(["qa", first.seed.scope, second.seed.scope]);
  expect(cases[0]!.request.source.text).toBe(text);
  expect(cases.map((c) => c.seed)).toEqual([undefined, first.seed, second.seed]);
});

test("rejects changed evidence and invalid stage requests", async () => {
  write("documents", { ...qa, source: { ...qa.source, text: text.trim() } });
  await expect(loadTier("smoke", root)).rejects.toThrow("revision mismatch");
  write("documents", qa, { ...qa, question: "leaked" });
  await expect(loadTier("smoke", root)).rejects.toThrow("documents.jsonl:2");
});

test("scopes uniquely pair seeds and update documents and cannot overlap QA", async () => {
  write("updates/seeds", first.seed, first.seed);
  await expect(loadTier("smoke", root)).rejects.toThrow("Duplicate seed");
  write("updates/seeds", first.seed);
  await expect(loadTier("smoke", root)).rejects.toThrow("Missing seed");
  write("updates/documents", second.document, second.document);
  await expect(loadTier("smoke", root)).rejects.toThrow("Duplicate document");
  write("updates/documents", qa);
  await expect(loadTier("smoke", root)).rejects.toThrow("Duplicate document");
  write("updates/documents");
  await expect(loadTier("smoke", root)).rejects.toThrow("Unmatched seed");
});

test("validates nested seed commands and their scope", async () => {
  for (const key of ["identify", "publish"] as const) {
    write("updates/seeds", { ...first.seed, [key]: { ...first.seed[key], scope: "other" } }, second.seed);
    await expect(loadTier("smoke", root)).rejects.toThrow("scope mismatch");
  }
  write("updates/seeds", { ...first.seed, release: {} }, second.seed);
  await expect(loadTier("smoke", root)).rejects.toThrow("seeds.jsonl:1");
});

for (const tier of tiers) {
  test.skipIf(!existsSync(`data/mixed-corpus/${tier}/documents.jsonl`))(
    `loads assembled ${tier}`,
    async () => {
      const cases = await loadTier(tier);
      const count = cases.filter((c) => c.seed).length;
      expect([cases.length - count, count]).toEqual(
        { smoke: [13, 2], core: [40, 8], expanded: [68, 12] }[tier],
      );
    },
  );
}
