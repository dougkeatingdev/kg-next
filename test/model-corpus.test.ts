import { expect, test } from "bun:test";
import { loadWorkload } from "../scripts/model-eval/corpus";
import { existsSync } from "node:fs";

const withCorpus = test.skipIf(!existsSync("data/mixed-corpus/expanded/documents.jsonl"));

for (const [tier, count, triples] of [
  ["smoke", 13, 3],
  ["core", 40, 8],
  ["expanded", 68, 16],
] as const) {
  withCorpus(tier + " keeps gold separate from model inputs", async () => {
    const { qa, updates, gold, deprecated } = await loadWorkload(tier);
    expect(qa).toHaveLength(count);
    expect(gold.size).toBe(count);
    expect(updates).toHaveLength(triples);
    expect(deprecated.size).toBe(triples);
    for (const input of qa) {
      expect(Object.keys(input).sort()).toEqual(["documents", "question", "scope"]);
      const label = gold.get(input.scope)!;
      expect(label.relevant.every((i) => !!input.documents[i])).toBeTrue();
      if (label.dataset === "longmemeval") expect(input.question).toMatch(/^\d{4}\/\d{2}\/\d{2}/);
    }
    for (const input of updates) {
      expect(Object.keys(input).sort()).toEqual(["id", "passage", "question", "scope"]);
      expect(deprecated.has(input.id)).toBeTrue();
      expect(JSON.parse(input.question)).toHaveLength(3);
    }
  });
}

withCorpus("smoke uses positional evidence and readable existing triples", async () => {
  const { qa, gold, updates, deprecated } = await loadWorkload("smoke", "new");
  expect(qa).toHaveLength(13);
  expect(gold.get("mix_03f3584c3fdabd01")?.relevant).toEqual([1, 2, 5]);
  const coach = updates.find((u) => u.scope === "update_6d11a1e7a9844328")!;
  expect(JSON.parse(coach.question)).toEqual(["Club Brugge K.V.", "head coach", "Philippe Clement"]);
  expect(deprecated.get(coach.id)).toBeTrue();
  expect([...deprecated.values()].filter((v) => !v)).toHaveLength(2);
});

withCorpus("expanded confirmation excludes prior scopes and strict removes shared bridges", async () => {
  const core = await loadWorkload("core");
  const fresh = await loadWorkload("expanded", "new");
  const strict = await loadWorkload("expanded", "strict");
  expect(fresh.qa).toHaveLength(28);
  expect(fresh.qa.some((q) => core.gold.has(q.scope))).toBeFalse();
  expect(fresh.updates).toHaveLength(8);
  expect(fresh.updates.some((u) => core.deprecated.has(u.id))).toBeFalse();
  expect(strict.qa).toHaveLength(26);
  expect(strict.qa.every((q) => fresh.gold.has(q.scope))).toBeTrue();
  expect(strict.updates.map((u) => u.id)).toEqual(fresh.updates.map((u) => u.id));
  await expect(loadWorkload("core", "strict")).rejects.toThrow("expanded");
});
