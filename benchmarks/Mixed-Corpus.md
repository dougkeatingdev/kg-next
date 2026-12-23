# Mixed regression corpus

Start with **smoke** for pipeline checks. Use **core** for quick comparisons while iterating. Freeze the candidate configuration before running **expanded** for confirmation. Each tier has two tracks with separate scoring. The build and tests are offline.

| Tier | MuSiQue questions | LongMemEval questions | EMERGE passages | Extraction calls | Approx. source tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| Smoke | 6 | 7 | 2 | 19 | 23,372 |
| Core (includes smoke) | 18 | 22 | 8 | 71 | 105,583 |
| Expanded (includes core) | 30 | 38 | 12 | 124 | 197,561 |

Use the [preprocessing benchmark](Preprocessing.md) to compare the original windows with larger slices, reuse successful chunks and replay completed drafts without provider calls.

## Use the bundled corpus

A fresh clone includes [smoke](../data/mixed-corpus/smoke/), [core](../data/mixed-corpus/core/) and [expanded](../data/mixed-corpus/expanded/). Each tier contains a manifest, question and document records, answer keys and graph update fixtures. See [dataset sources and license notices](../data/mixed-corpus/README.md). Validate the corpus from the project root after installing dependencies.

```powershell
bun --no-env-file test ./test/corpus.test.ts ./test/model-corpus.test.ts
```

### Optional rebuild

Run `bun --no-env-file scripts/corpus.ts` to replace the tracked fixtures in `data/mixed-corpus/{smoke,core,expanded}/`. The optional positional argument replaces the default dataset root `../kg-datasets/data`. The two external inputs are `musique/musique_ans_v1.0_dev.jsonl` and `longmemeval/longmemeval_s_cleaned.json`. The [core EMERGE sample](emerge-sample.jsonl) and [additional passages](emerge-expanded.jsonl) are pinned in this project. Each manifest records input hashes, coverage, IDs and chunk counts. Review the diff after a rebuild.

Each tier's JSONL files are exact prefixes of the next tier's files. Reuse stored stages with the same provider, chunking, and catalog to expand from smoke to core in **52 additional extraction calls** and core to expanded in **53 more**. Use fresh graphs to benchmark a changed extractor. Reusing stages would measure cached results.

## Confirm a change

Compare the baseline and candidate on the same 32 new cases. In `expanded/manifest.json`, use `confirmation.questionScopes` for the 28 new QA rows and `confirmation.updateScopes` for the four new update rows. Filter each JSONL by its `scope`. Report these scores separately from the cumulative 80-case result so improvements on core cannot mask regressions on the new cases.

Expanded has five answerable examples per question type and two abstentions per eligible LongMemEval type. Each remaining MuSiQue `4hop2` chain overlaps with core. The two added cases each reuse one intermediate paragraph, with distinct final evidence and answers. Exclude `confirmation.sharedBridgeScopes` for a 30-case check without repeated reference evidence. The small counts support regression checks, not statistical confirmation.

## Question answering

Each line of `documents.jsonl` is a [document staging request](../docs/Identity-Ingestion.md). Match files by `scope` and query only that scope. Different histories can describe different people as “I”. Prefer isolated benchmark graphs and keep their catalog policy fixed. Do not ingest the manifest, questions, or answer keys.

1. Submit the document to `/v1/documents/stage` and review and commit the proposals. Staging alone creates no searchable facts. The source has no invented default validity dates. Document any benchmark convention for undated facts, schema promotion, and entity resolution. Count incomplete ingestion separately.
2. Use `questions.jsonl` field `ask` for [local question answering](../docs/Ask.md) or `request` for `/v1/query` retrieval. Both are validated request bodies. Set `X-KG-Scopes` to the matching scope. The local ask path uses no model by default. Both requests default to `semantic: "off"`. Opt into embeddings separately. LongMemEval preserves the original local clock in `questionDate` and uses its calendar day as valid time. Session timestamps are part of the evidence. They are not database revision times.
3. Score against `gold.jsonl` after inference. Match citations by source **and section offsets** because multiple passages share one document. Section spans are half-open, in UTF-16 units. MuSiQue includes aliases, hop order and original paragraph indexes. Report answer match and fraction of questions with every supporting hop retrieved. For LongMemEval score answerable session recall separately from abstention accuracy. Use semantic review for preferences and allowed alternative answers. A referenced session on an abstention case may contain only a partial clue.

### Selection and limitations

- MuSiQue covers `2hop`, both three-hop shapes and all three four-hop shapes. Keep all 60 supporting paragraphs in core, their titles and three distractors per question.
- LongMemEval covers single-session user, assistant and preference recall, multi-session aggregation, knowledge updates and temporal reasoning. Core includes 35 full referenced sessions and 44 distractors, preserving every turn in chronological session order. It covers elapsed time, recency and ordering. All four types with abstention examples contribute one each. Smoke uses one user-recall abstention.
- Within coverage constraints, rank by input length including overlap plus a 3,000-character penalty per extraction call. Prefer short distractors with question-word overlap. Avoid repeated reference passages except for the two disclosed intermediate hops. Exclude repeated reference session IDs, duplicate MuSiQue answers, ambiguous references, future sessions and incomplete positive turn annotations.
- Core has three answerable questions per type. Short-context selection uses evidence labels and deliberately favors short examples. This makes distractors easier and reduces long-range retrieval pressure. These are regression checks. For external comparisons or tail-latency measurements, restore full histories and use a representative unseen sample.

## EMERGE graph updates

Use a **fresh graph for each passage**. The first two cases cover all five operations. The eight core passages cover 2019-2025 with three distinct passages per operation. The four additional passages use a separate predicate catalog to preserve the original starting graphs. Expanded covers every operation in at least five passages.

| Operation | Core targets | Expanded targets | What to check |
| --- | ---: | ---: | --- |
| Exists | 5 | 10 | Preserve the existing fact without duplicating it. |
| Add | 3 | 5 | Connect two known entities. |
| Mint+Add | 3 | 6 | Create one identity and link it to a known entity. |
| Infer | 5 | 7 | Evaluate inferred relationships separately from explicit claims. |
| Deprecate | 3 | 6 | End a previously valid relationship while preserving its history. |

1. For a row of `updates/seeds.jsonl`, call `graph.release(seed.release)`, then `graph.identify(seed.identify, [seed.scope])`, then `graph.publish(seed.publish)` if present. Capture the resulting knowledge revision. This initializes the catalog, known aliases and prior triples from structured data without a text extraction call.
2. Stage the matching `updates/documents.jsonl` row. Evaluate the system’s proposed changes before any human corrections. Only the passage belongs in the extraction input. Explicit-only extraction cannot be expected to generate all Infer links. Keep inferred links separate from verbatim evidence.
3. Use `updates/gold.jsonl` only for scoring. Compare operation and canonical subject, predicate, object IDs. Measure target recall by operation. Check supplied P580 start and P582 end dates separately. For a deprecation, query the old revision and the updated revision on both sides of the boundary. The release timestamp and snapshot date describe the source, and do not establish real-world validity. The seed uses January 1 as a test baseline.

These small starting graphs use the reference labels to select known endpoints, aliases and prior edges. This simplifies entity linking and excludes unrelated neighbors. The catalog uses Wikidata property IDs with label aliases and set cardinality. The sample omits predictions and triples without a positive 405B assessment. Missing targets do not establish false positives. This setup cannot reproduce full-snapshot EMERGE scores.

### Attribution

The [EMERGE benchmark](https://github.com/klimzaporojets/emerge) by Klim Zaporojets, Daniel Daza, Edoardo Barba, Ira Assent, Roberto Navigli and Paul Groth supplies the [evaluation records](https://huggingface.co/datasets/klimzaporojets/emerge-benchmark/tree/main/evaluation_set). The sample and its derived data are shared under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Wikipedia passages are credited to the contributors of the corresponding article. Each sample revision links to its original article through the generated update key. The selection uses the first weekly delta ending January 8 of each year, with untouched passages and a projection of the identifiers, labels, operation and time qualifiers. Each target tuple stores the source operation code, Wikidata triple, labels, qualifier property and date. All emerging endpoints in this selection are subjects.

## Cost accounting

For the same 40 QA cases the full-context baseline packs whole sections into documents of up to 250,000 UTF-16 units. It takes 992 extraction calls and 11,485,927 input units. Compact QA takes 63 calls and 420,834 units. EMERGE adds eight calls and 1,498 units. The manifest's `full` and `compact` counts cover QA alone. `combined` includes updates.

The real chunker counted nonblank slices at 12,000 units with 512 overlap, using a mock extractor. The source token estimate divides total input units by four. It excludes prompt overhead, responses, retries, optional question planning, synthesis and embeddings. The service embeds published claim renderings in batches within a scope. Actual embedding volume depends on what is published. Keep embeddings disabled for graph-only checks, and reuse a published index when comparing retrieval plans.
