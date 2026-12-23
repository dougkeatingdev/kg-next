import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { querySchema, stageSchema } from "../src/contracts";
import { extractDocument } from "../src/document";
import { askSchema } from "../src/ask-contracts";
import { emergeCases, updateCoverage } from "./emerge";

type Step = { id: number; question: string; answer: string; paragraph_support_idx: number };
type Music = {
  id: string;
  question: string;
  answer: string;
  answer_aliases: string[];
  answerable: boolean;
  question_decomposition: Step[];
  paragraphs: { idx: number; title: string; paragraph_text: string; is_supporting: boolean }[];
};
type Turn = { role: string; content: string; has_answer?: boolean };
type Memory = {
  question_id: string;
  question_type: string;
  question_date: string;
  question: string;
  answer: string | number;
  answer_session_ids: string[];
  haystack_dates: string[];
  haystack_session_ids: string[];
  haystack_sessions: Turn[][];
};
type Unit = {
  index: number;
  text: string;
  reference: boolean;
  session?: string;
  date?: string;
  turns?: number[];
};
type Candidate = {
  dataset: "musique" | "longmemeval";
  id: string;
  type: string;
  question: string;
  date?: string;
  answer: string | number;
  abstain: boolean;
  aliases?: string[];
  steps?: Step[];
  units: Unit[];
};

const musicTypes = ["2hop", "3hop1", "3hop2", "4hop1", "4hop2", "4hop3"];
const memoryTypes = [
  "single-session-user",
  "single-session-assistant",
  "single-session-preference",
  "multi-session",
  "knowledge-update",
  "temporal-reasoning",
];
const abstainTypes = ["single-session-user", "multi-session", "knowledge-update", "temporal-reasoning"];
const sha = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const settings = { chunkSize: 12_000, overlap: 512 };
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function musicCase(row: Music): Candidate {
  const type = row.id.split("_")[0]!;
  const units = row.paragraphs.map((p) => ({
    index: p.idx,
    text: p.title + "\n" + p.paragraph_text,
    reference: p.is_supporting,
  }));
  const refs = units.filter((u) => u.reference);
  assert(row.answerable && musicTypes.includes(type) && refs.length === Number(type[0]));
  assert.equal(new Set(units.map((u) => u.index)).size, units.length);
  assert.deepEqual(
    refs.map((u) => u.index).sort(),
    row.question_decomposition.map((s) => s.paragraph_support_idx).sort(),
  );
  return {
    dataset: "musique",
    id: row.id,
    type,
    question: row.question,
    answer: row.answer,
    abstain: false,
    aliases: row.answer_aliases,
    steps: row.question_decomposition,
    units,
  };
}

// Dates lack timezone offsets. Compare the supplied local clock, ignoring weekday labels.
function clock(value: string) {
  assert(/^\d{4}\/\d{2}\/\d{2} \(\w{3}\) \d\d:\d\d$/.test(value), value);
  return value.slice(0, 10) + " " + value.slice(-5);
}

export function memoryCase(row: Memory): Candidate {
  const { haystack_session_ids: ids, haystack_dates: dates, answer_session_ids: refs } = row;
  assert.equal(ids.length, row.haystack_sessions.length);
  assert.equal(ids.length, dates.length);
  assert(refs.length && refs.every((id) => ids.includes(id)));
  const abstain = row.question_id.endsWith("_abs");
  assert((abstain ? abstainTypes : memoryTypes).includes(row.question_type));
  const units = row.haystack_sessions.map((session, index) => {
    const date = dates[index]!;
    const turns = session.flatMap((t, i) => (t.has_answer ? [i] : []));
    const reference = refs.includes(ids[index]!);
    assert(reference || !turns.length);
    return {
      index,
      session: ids[index]!,
      date,
      reference,
      turns,
      text: [date, ...session.map((t) => t.role + ": " + t.content)].join("\n"),
    };
  });
  units.sort((a, b) => compare(clock(a.date), clock(b.date)) || a.index - b.index);
  return {
    dataset: "longmemeval",
    id: row.question_id,
    type: row.question_type,
    date: row.question_date,
    question: row.question,
    answer: row.answer,
    abstain,
    units,
  };
}

const stop = new Set(
  "this that what which when where have were with from would could about some there will they does how many your their please".split(
    " ",
  ),
);
function words(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !stop.has(w)));
}

export function compact(c: Candidate) {
  const refs = c.units.filter((u) => u.reference);
  // Exclude ambiguous references, future evidence and incomplete positive annotations.
  if (c.date) {
    const cutoff = clock(c.date);
    if (
      refs.some(
        (u) =>
          clock(u.date!) > cutoff ||
          c.units.filter((v) => v.session === u.session).length !== 1 ||
          (!c.abstain && !u.turns?.length),
      )
    )
      return;
  }
  const terms = words(c.question);
  const count = c.dataset === "musique" ? 3 : 2;
  const pool = c.units.filter((u) => !u.reference && (!c.date || clock(u.date!) <= clock(c.date)));
  const ceiling = c.date ? 3_500 : 900;
  const candidates = pool.filter((u) => u.text.length >= 150 && u.text.length <= ceiling);
  if (candidates.length < count) return;
  // Prefer short on-topic distractors. Never use the expected answer as a search term.
  const ranked = candidates
    .map((unit) => {
      const overlap = [...words(unit.text)].filter((w) => terms.has(w)).length;
      return { unit, score: unit.text.length / ceiling - 0.45 * Math.min(3, overlap) };
    })
    .sort((a, b) => a.score - b.score || a.unit.index - b.unit.index);
  const keep = new Set([...refs, ...ranked.slice(0, count).map((r) => r.unit)]);
  const units = c.units.filter((u) => keep.has(u));
  if (new Set(units.map((u) => u.text)).size !== units.length) return;
  if (c.date && new Set(units.map((u) => u.session)).size !== units.length) return;
  return units;
}

// Exercise the service chunker with a counting double. No model, graph or API key is used.
export async function measure(text: string) {
  let calls = 0,
    inputChars = 0;
  const result = await extractDocument(
    text,
    [],
    {
      extract: async (slice) => {
        calls++;
        inputChars += slice.length;
        return [];
      },
    },
    settings,
  );
  assert.equal(result.failures.length, 0);
  return { calls, inputChars, chars: text.length };
}

const joinText = (units: Unit[]) => units.map((u) => u.text).join("\n\n");
async function fullCost(units: Unit[]) {
  const cost = { calls: 0, inputChars: 0, chars: 0 };
  let text = "";
  for (const u of units) {
    if (text.length + 2 + u.text.length > 250_000) {
      add(cost, await measure(text));
      text = "";
    }
    text += (text ? "\n\n" : "") + u.text;
  }
  add(cost, await measure(text));
  return cost;
}
type Cost = Awaited<ReturnType<typeof measure>>;
function add(total: Cost, next: Cost) {
  total.calls += next.calls;
  total.chars += next.chars;
  total.inputChars += next.inputChars;
}

export function materialize(c: Candidate, units: Unit[]) {
  const id = "mix_" + sha(c.dataset + "/" + c.id).slice(0, 16);
  const text = joinText(units);
  const revision = sha(text);
  const document = stageSchema.parse({
    scope: id,
    operation: id + "_" + revision,
    ...settings,
    source: { id, family: id, revision, text },
  });
  const request = querySchema.parse({
    query: c.question,
    semantic: "off",
    ...(c.date && { at: c.date.slice(0, 10).replaceAll("/", "-") }),
  });
  const ask = askSchema.parse({ question: c.question, at: request.at });
  const question = { scope: id, questionDate: c.date, request, ask };
  let start = 0;
  const sections = units.map(({ text, ...metadata }) => {
    const end = start + text.length;
    assert.equal(document.source.text.slice(start, end), text);
    const section = { ...metadata, start, end };
    start = end + 2;
    return section;
  });
  const gold = {
    scope: id,
    dataset: c.dataset,
    originalId: c.id,
    type: c.type,
    abstain: c.abstain,
    answer: c.answer,
    aliases: c.aliases,
    decomposition: c.steps,
    sections,
  };
  return { document, question, gold };
}

async function rank(c: Candidate) {
  const units = compact(c);
  if (!units) return;
  const cost = await measure(joinText(units));
  return {
    c,
    units,
    cost,
    refs: units.filter((u) => u.reference),
    score: cost.inputChars + 3_000 * cost.calls,
  };
}
type Ranked = NonNullable<Awaited<ReturnType<typeof rank>>>;

async function select(cases: Candidate[]) {
  const pool: Ranked[] = [];
  for (const c of cases) {
    const row = await rank(c);
    if (row) pool.push(row);
  }
  pool.sort((a, b) => a.score - b.score || compare(a.c.id, b.c.id));
  const used = new Set<string>();
  const selected: Ranked[] = [];
  function pick(type: string, abstain = false, condition: (r: Ranked) => boolean = () => true, allowBridge = false) {
    for (const row of pool) {
      const { c, refs } = row;
      if (c.type !== type || c.abstain !== abstain || !condition(row)) continue;
      // Many MuSiQue questions paraphrase the same chain. LongMemEval can reuse a history.
      const keys = [c.id.replace(/_abs$/, ""), c.question.toLowerCase()];
      if (c.dataset === "musique") keys.push("answer:" + String(c.answer).toLowerCase());
      if (keys.some((key) => used.has(key))) continue;
      const evidence = refs.map((u) => u.session?.replace(/_abs$/, "") ?? u.text);
      const repeated = evidence.filter((key) => used.has(key));
      if (repeated.length) {
        // Every remaining 4hop2 chain shares evidence with core. Only an
        // intermediate paragraph may repeat, never the answer-bearing hop.
        const finalIndex = c.steps?.at(-1)?.paragraph_support_idx;
        if (!allowBridge || repeated.length > 1 ||
          refs.some((u) => u.index === finalIndex && used.has(u.text))) continue;
      }
      evidence.forEach((key) => used.add(key));
      keys.forEach((key) => used.add(key));
      selected.push(row);
      return;
    }
    throw new Error("Insufficient distinct cases for " + type + (abstain ? " abstention" : ""));
  }
  for (const type of [...musicTypes, ...memoryTypes]) pick(type);
  pick(abstainTypes[0]!, true);
  const smokeSize = selected.length;
  for (let round = 1; round <= 2; round++) {
    for (const type of musicTypes) pick(type);
    for (const type of memoryTypes) {
      if (type === "temporal-reasoning") {
        pick(type, false, (r) =>
          round === 1 ? r.refs.length === 2 && /^which/i.test(r.c.question) : r.refs.length >= 3,
        );
      } else if (type === "multi-session" && round === 2) {
        pick(type, false, (r) => r.refs.length >= 3 && typeof r.c.answer === "number");
      } else pick(type);
    }
  }
  for (const type of abstainTypes.slice(1)) pick(type, true);
  const coreSize = selected.length;
  // Reserve the rarer abstention histories before picking the remaining positives.
  for (const type of abstainTypes) pick(type, true);
  for (let round = 0; round < 2; round++) {
    for (const type of musicTypes) pick(type, false, undefined, type === "4hop2");
    for (const type of memoryTypes) {
      if (type === "temporal-reasoning") {
        pick(type, false, (r) => r.refs.length === 2 && (round === 0 ? /^how many/i : /^which/i).test(r.c.question));
      } else if (type === "multi-session" && round === 1) {
        pick(type, false, (r) => r.refs.length >= 3);
      } else pick(type);
    }
  }
  return { selected, smokeSize, coreSize };
}

async function build(root: string) {
  const musicPath = "musique/musique_ans_v1.0_dev.jsonl";
  const memoryPath = "longmemeval/longmemeval_s_cleaned.json";
  const updatePath = "benchmarks/emerge-sample.jsonl";
  const sample = await Bun.file(updatePath).text();
  const updates = emergeCases(sample);
  // Build the additional catalog independently to keep existing seeds unchanged.
  const extraPath = "benchmarks/emerge-expanded.jsonl";
  const extraSample = await Bun.file(extraPath).text();
  const extraUpdates = emergeCases(extraSample);
  const allUpdates = [...updates, ...extraUpdates];
  assert.equal(new Set(allUpdates.map((r) => r.gold.scope)).size, allUpdates.length);
  const m = await Bun.file(join(root, musicPath)).bytes();
  const l = await Bun.file(join(root, memoryPath)).bytes();
  const music = new TextDecoder()
    .decode(m)
    .trim()
    .split(/\r?\n/)
    .map((line) => musicCase(JSON.parse(line)));
  const memory = (JSON.parse(new TextDecoder().decode(l)) as Memory[]).map(memoryCase);
  const cases = [...music, ...memory];
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  const inputs = [
    { path: musicPath, sha256: sha(m), rows: music.length },
    { path: memoryPath, sha256: sha(l), rows: memory.length },
    { path: updatePath, sha256: sha(sample), rows: updates.length },
  ];
  const { selected, smokeSize, coreSize } = await select(cases);
  const results: (ReturnType<typeof materialize> & { cost: Cost; full: Cost })[] = [];
  for (const { c, units, cost } of selected) {
    results.push({ ...materialize(c, units), cost, full: await fullCost(c.units) });
  }
  assert.equal(new Set(results.map((r) => r.gold.scope)).size, results.length);
  // Keep the smaller run as a byte-identical prefix, without grouping by answerability.
  const byScope = (a: (typeof results)[number], b: (typeof results)[number]) =>
    compare(a.gold.scope, b.gold.scope);
  const ordered = [
    ...results.slice(0, smokeSize).sort(byScope),
    ...results.slice(smokeSize, coreSize).sort(byScope),
    ...results.slice(coreSize).sort(byScope),
  ];
  const tiers = [
    { tier: "smoke", rows: ordered.slice(0, smokeSize), updateRows: updates.slice(0, 2) },
    { tier: "core", rows: ordered.slice(0, coreSize), updateRows: updates },
    { tier: "expanded", rows: ordered, updateRows: allUpdates },
  ];
  const coreEvidence = new Set(selected.slice(0, coreSize).flatMap((r) => r.refs.map((ref) => ref.text)));
  const sharedBridges = new Set(selected.slice(coreSize)
    .filter((r) => r.refs.some((ref) => coreEvidence.has(ref.text)))
    .map((r) => r.c.id));
  let previousCalls = 0;
  for (const { tier, rows, updateRows } of tiers) {
    const dir = join("data", "mixed-corpus", tier);
    const compact = { calls: 0, chars: 0, inputChars: 0 },
      full = { ...compact };
    for (const row of rows) {
      add(compact, row.cost);
      add(full, row.full);
    }
    const updateCost = { calls: 0, chars: 0, inputChars: 0 };
    for (const row of updateRows) add(updateCost, await measure(row.document.source.text));
    const combined = { ...compact };
    add(combined, updateCost);
    const summary = {
      questions: rows.length,
      abstentions: rows.filter((r) => r.gold.abstain).length,
      compact,
      full,
      updatePassages: updateRows.length,
      updateCost,
      combined,
      estimatedSourceTokens: Math.ceil(combined.inputChars / 4),
    };
    const coverage = [...musicTypes, ...memoryTypes].map((type) => {
      const matches = rows.filter((r) => r.gold.type === type);
      const abstentions = matches.filter((r) => r.gold.abstain).length;
      return {
        dataset: matches[0]!.gold.dataset,
        type,
        answerable: matches.length - abstentions,
        abstentions,
      };
    });
    const manifest = {
      tier,
      inputs: tier === "expanded"
        ? [...inputs, { path: extraPath, sha256: sha(extraSample), rows: extraUpdates.length }]
        : inputs,
      settings,
      summary,
      ...(tier === "expanded" && {
        confirmation: {
          questionScopes: rows.slice(coreSize).map((r) => r.gold.scope),
          updateScopes: extraUpdates.map((r) => r.gold.scope),
          sharedBridgeScopes: rows.filter((r) => sharedBridges.has(r.gold.originalId)).map((r) => r.gold.scope),
          additionalCalls: combined.calls - previousCalls,
        },
      }),
      coverage,
      updateCoverage: updateCoverage(updateRows),
      updates: updateRows.map(({ gold, seed }) => ({ scope: gold.scope, id: gold.originalId, snapshot: seed.snapshot })),
      cases: rows.map(({ gold, cost }) => ({
        scope: gold.scope,
        dataset: gold.dataset,
        id: gold.originalId,
        type: gold.type,
        abstain: gold.abstain,
        units: gold.sections.length,
        references: gold.sections.filter((s) => s.reference).length,
        ...cost,
      })),
    };
    for (const key of ["document", "question", "gold"] as const) {
      const name = key === "gold" ? key : key + "s";
      await Bun.write(join(dir, name + ".jsonl"), rows.map((r) => JSON.stringify(r[key])).join("\n") + "\n");
    }
    for (const key of ["document", "seed", "gold"] as const) {
      const name = key === "gold" ? key : key + "s";
      await Bun.write(join(dir, "updates", name + ".jsonl"), updateRows.map(r => JSON.stringify(r[key])).join("\n") + "\n");
    }
    await Bun.write(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    previousCalls = combined.calls;
    console.log(dir, summary);
  }
}

if (import.meta.main) {
  assert(Bun.argv.length <= 3, "Usage: bun --no-env-file scripts/corpus.ts [dataset-root]");
  await build(resolve(Bun.argv[2] ?? "../kg-datasets/data"));
}
