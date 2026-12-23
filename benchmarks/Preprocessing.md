# Mixed-corpus preprocessing

The [mixed corpus](Mixed-Corpus.md) has 68 question-answering cases and 12 graph updates. The extraction runner reads the original QA and update staging documents plus update seeds. Questions, answer keys and selection metadata stay out of preprocessing. No case is dropped, shortened or concatenated with another case.

## Measured workload

The baseline follows the 12,000-unit corpus configuration. The experimental `packed` profile uses up to 24,000 UTF-16 units per slice. Both retain 512 units of overlap and use the service's sentence and Unicode boundaries. The service defaults remain unchanged.

| Tier | Documents | Baseline calls | Packed calls | Additional packed calls | Baseline source tokens¹ | Packed source tokens¹ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Smoke | 15 | 19 | 15 | 15 | 23,372 | 22,860 |
| Core | 48 | 71 | 54 | 39 | 105,583 | 103,407 |
| Expanded | 80 | 124 | 93 | 39 | 197,561 | 193,593 |

¹ Approximate source tokens equal input UTF-16 units divided by four, rounded up. Both profiles reuse checkpoints across tiers. The baseline already accounts for the corpus designer's selection and reuse.

Across all tiers, packing removes 31 requests (25%). Repeated input due to overlap drops from 22,528 to 6,656 units. Total source input drops 2.0%, from 790,243 to 774,371 units. The 767,715 original units stay intact. Serialized Mastra request bodies, including instructions, JSON escaping and schema, fall from 1,204,553 to 1,090,228 bytes (9.5%). Bytes and estimates cannot determine a provider bill. Output tokens and failure rates can dominate.

## Local time

The [raw measurements](preprocessing.json) use Bun 1.3.13 on Windows, three paired repetitions after warmup, a fresh cache per configuration and reversed run order on alternating repetitions. Each run proceeds through smoke, core and expanded. Each tier stages its complete case set in fresh embedded SurrealDB storage. The runner reads existing chunk checkpoints before requesting new slices. It sends real serialized requests to a local stub that returns empty observations. The time includes loading, validation, chunking, cache operations, Mastra, graph initialization, seed publication and staging. It excludes process startup, network time, generation, full draft export and the separate warm-read probe.

| Profile | Workers | Median total for all three tiers | Median expanded checkpoint read |
| --- | ---: | ---: | ---: |
| Baseline | 1 | 4.447 s | 30.1 ms |
| Packed | 1 | 4.237 s | 27.8 ms |
| Baseline | 4 | 1.882 s | 13.6 ms |
| Packed | 4 | 1.789 s | 10.0 ms |

Total time is the median of each repetition's sum of `preparedMs` and `stageMs` over all tiers. Four workers account for most of the local speedup. Use baseline with four workers when preserving extraction context is essential. Larger slices can change extraction recall, introduce quote ambiguity or hit the response limit. Test them on real responses before changing the service. The local runs establish neither extraction accuracy nor provider latency.

## Commands

From the project root, inspect the workload and reproduce the offline trial. The second command rewrites the timing report. The stub uses a temporary cache that is discarded after the trial.

```powershell
bun --no-env-file scripts/preprocess.ts
bun --no-env-file scripts/preprocess.ts --benchmark
```

For an **opt-in paid smoke comparison**, run the following on a host with OpenRouter access. The backend reads `.env` explicitly for live runs. The timeout override applies only to this process.

```powershell
bun --no-env-file scripts/preprocess.ts --live --tier smoke --profile both --workers 4 --max-calls 23 --timeout-ms 120000
```

The two profiles share 11 identical smoke inputs, so the combined run has 23 unique HTTP requests at most. The transport enforces the cap across both profiles and blocks duplicate sends. A failure can leave fewer completed cases. Provider usage is attributed to each profile that required a request. Use the overall report to see spending for this invocation because summing the profile totals double counts shared inputs. Missing usage and incomplete profile costs are `null`. `requestMsSum` sums individual request durations, which can overlap. `elapsedMs` measures the combined run.

For offline reuse after a live run, use the same model and profile. The replay command never requests missing slices.

```powershell
bun --no-env-file scripts/preprocess.ts --replay --tier smoke --profile both
```

### Diagnosing incomplete runs

The December 23 smoke comparison (`smoke-both-1798054346042.json`) recorded HTTP 200 for all 23 requests and 23 usage callbacks. Thirteen attempts failed, none reached the saturation limit, and the report did not save the causes. A read-only check of the original checkpoints recovered 10 valid chunks, enough for six baseline and five packed documents. The five paired drafts agreed on all 176 proposals. That comparison excludes the incomplete documents.

New reports include `failureCounts` for grounding, interval, invalid response, timeout, generation, invalid rows and unknown failures. A full 100-row result is still reported separately as saturated. Reports omit error messages and provider bodies. A callback can supply only some usage fields. For each field, `usageCoverage` gives the known count, missing count and known subtotal. Profile coverage includes required checkpoints that were not sent in this run. Use the overall report for this run's charges. A missing field leaves its total unknown, and the original report cannot reconstruct those subtotals.

### Checkpoint and review boundaries

- The runner writes checkpoints, per-stage review drafts and run summaries under `data/preprocessing/`. These files contain evidence and are ignored by Git. Keep them private. A checkpoint is bound to the model, prompt, output schema, scope, source ID and revision, catalog and exact slice. Use a new cache if a provider changes the model behind an unchanged identifier.
- Each successful chunk is saved atomically. Invalid spans, malformed responses and responses reaching the 100-observation ceiling stay incomplete. Only fully covered documents enter staging. Exit code 2 means work remains. Rerun to fill missing checkpoints, or compare the baseline if packing saturates. The document limit remains 250 distinct proposals.
- The combined report compares identical grounded proposals on paired complete cases, ignoring only chunk numbers. Agreement can expose drift. It cannot establish recall or correctness. Inspect disagreement and undated facts before publication. Use the corpus guide's independent confirmation cases for subsequent scoring.
- QA drafts share one empty-catalog database per batch with separate scope authorization. Each EMERGE case starts in a fresh graph with only its seed catalog, identities and prior claims. The runner never publishes extracted claims, calls embeddings or changes the service database. Evaluators can use `stagePrepared` with a review callback while the isolated graph is open.
- For ordinary publication the embedding worker now batches each identical rendering once within its own scope, retaining independent writes and retries for each assertion. Embedding savings are excluded from these figures.
