# Embedded retrieval evaluation

**23 December 2026 · Windows x64 · Bun 1.3.13 · embedded SurrealDB 4.1.5**

Keep full-dimensional exact scoring as the default. For an opt-in trial on a new graph, start with `KG_INDEX_DIMENSIONS=512`, `KG_DENSE_CANDIDATES=512` and `KG_RETRIEVAL_PLAN=dual` when using 1,024-dimensional embeddings. A 320-candidate trial is worth including when measuring latency. Validate both settings on the actual encoder, documents, permissions and query mix before enabling either by default.

## Results on persistent storage

Each row below reports **unfiltered** queries. Recall is the mean fraction of the exact full-vector top ten recovered after native search and rescoring. Timings are milliseconds for `Graph.query`. Current reads used HNSW in the dual plan. Pinned reads used DiskANN. Each row links to the full measurements and representative query plans.

| Facts | Indexed dimensions | Pool | Current / old recall | Current exact p50 | Current dual p50 / p95 | Old exact p50 | Old dual p50 / p95 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [2,500](surrealkv-256.json) | 256 | 160 | 99.5% / 98.5% | 334.4 | 37.3 / 41.6 | 324.6 | 50.3 / 55.9 |
| [2,500](surrealkv-512.json) | 512 | 160 | 100% / 100% | 288.9 | 38.4 / 46.7 | 279.8 | 49.7 / 69.7 |
| [10,000](surrealkv-10k-512.json) | 512 | 160 | 93% / 94% | 1,240.2 | 52.3 / 61.1 | 1,194.1 | 72.8 / 86.5 |
| [10,000](surrealkv-10k-wide.json) | 512 | 512 | 100% / 100% | 1,159.0 | 88.7 / 122.4 | 1,292.1 | 118.0 / 148.9 |
| [10,000, second seed](surrealkv-10k-holdout.json) | 512 | 320 | 100% / 100% | 1,223.1 | 70.4 / 94.1 | 1,184.1 | 96.8 / 121.4 |

The wider 10,000-fact trial had 80 reference reads and 160 indexed comparisons across both snapshots and four filter levels. All 160 matched the exact ordering. The second seed had 96 reference reads and 192 matching comparisons. Across the five runs, all 1,728 requests returned the expected number of results without fallback or execution errors. Every predicate-filtered cell recovered all eligible top-ten results.

At 512 candidates, current DiskANN alone measured 136.9 ms at p50, compared with 88.7 ms for HNSW. Both plans used the same physical database with both indexes maintained, so this comparison only measures how the **read path** changed. At 2,500 facts, widening both indexes from 256 to 512 dimensions increased total logical database file sizes before close from 188.7 MB to 233.5 MB. This includes the ledger, sources, full vectors and all other data. It does not isolate index size or write amplification.

Even the second seed's 94.1 ms p95 for current queries exceeded the design's proposed 80 ms end-to-end hybrid target. Small cells of 10–20 queries give unstable tail estimates. These runs exclude HTTP, access checks, real model latency, queueing and response serialization. No production service target has been established.

## Why the shortlist matters

The [exhaustive prefix sweep](prefix.json) ranks the same unfiltered vectors at several widths with no ANN index. It counts how many of the full-vector top ten are present in a given pool before reranking. For the first 10,000-fact sample, the following percentages are current / historical.

| Dimensions | 160 candidates | 256 candidates | 384 candidates | 512 candidates |
| ---: | ---: | ---: | ---: | ---: |
| 128 | 48% / 48% | 59% / 57% | 68% / 66% | 79% / 80% |
| 256 | 76% / 74% | 89% / 84% | 93% / 92% | 96% / 97% |
| 512 | 93% / 94% | 99% / 99% | 100% / 100% | 100% / 100% |
| 1,024 | 100% / 100% | 100% / 100% | 100% / 100% | 100% / 100% |

With 512 dimensions and 160 candidates the exhaustive prefix scan had the same aggregate recall as the indexed runs. The narrow pool alone can explain the observed loss. This synthetic generator uses clustered random vectors and makes no assumption about how a trained encoder distributes semantic information across dimensions.

## Evidence and ranking checks

The [labeled fixture](quality.json) contains 61 initial public facts, one bounded ownership correction and a staff-only fact. Each of four configurations answers the same eight labeled queries and two deliberately unanswerable ones. It also checks the source quote and offsets of each result and preserves the two-hop proofs for the old and corrected owner. Both expected paths and both negative path cases passed.

| Search channels | Plans | Recall@50 | nDCG@10 | MRR@50 | Unanswerable queries returning candidates |
| --- | --- | ---: | ---: | ---: | ---: |
| Identifier and BM25 | exact and dual | 0.625 | 0.625 | 0.625 | 0 of 2 |
| Identifier, BM25 and dense | exact and dual | 1.000 | 1.000 | 1.000 | 2 of 2 |

Only answerable queries enter the means. The deterministic local encoder has a built-in synonym dictionary, which makes this a regression check for fusion and permissions. Three synonym queries account for the measured gain. Both hybrid variants returned 50 unrelated candidates for each unanswerable query while respecting permissions. A downstream answer generator must verify support independently. These artificial labels cannot establish real retrieval quality or an abstention threshold.

The [concurrent correction check](concurrency.json) uses one publisher and four readers in memory. It replaced 32 slots in each of 20 commits, with every fourth read pinned to the first data revision. Of 160 reads, 31 spanned an observed commit. All 5,120 returned proofs agreed with their captured revision, including reads during embedding lag. This is a closed-loop correctness test.

## Reproduce locally

Run from the repository root. The scripts use synthetic data and disposable embedded stores. They do not use OpenRouter or open the application's configured database.

```powershell
bun --no-env-file scripts/benchmark.ts --store surrealkv --rows 2500 --queries 20 --dimensions 1024 --index-dimensions 256 --candidates 160
bun --no-env-file scripts/benchmark.ts --store surrealkv --rows 2500 --queries 20 --dimensions 1024 --index-dimensions 512 --candidates 160
bun --no-env-file scripts/benchmark.ts --store surrealkv --rows 10000 --queries 10 --dimensions 1024 --index-dimensions 512 --candidates 160
bun --no-env-file scripts/benchmark.ts --store surrealkv --rows 10000 --queries 10 --dimensions 1024 --index-dimensions 512 --candidates 512
bun --no-env-file scripts/benchmark.ts --store surrealkv --rows 10000 --queries 12 --dimensions 1024 --index-dimensions 512 --candidates 320 --seed 732
bun --no-env-file scripts/prefix.ts
bun --no-env-file scripts/quality.ts
bun --no-env-file scripts/concurrent.ts
```

The machine had a Ryzen 9 7900X and approximately 64 GiB RAM. The dense workload uses seed 731 unless overridden, 17 clusters, one visibility scope, one fact per subject and probes with no lexical or exact overlap. Each round commits 50 or 125 replacements, drains the embedding worker, waits for index compaction and executes the three plans in rotating order. It queries the new head and the original revision at 100%, 10%, 1% and roughly 0.1% eligibility. Each result is checked against the expected subject revision and predicate. The script verifies native KNN scans with `EXPLAIN`. JSON reports include the setup, correction, latency, memory, disk and plan measurements. The exact comparator limits these runs to 25,000 rows.

Before broader rollout, collect time-split judgments on real content, including unanswerable questions. Measure ingress-to-evidence latency under increasing open-loop traffic, compare separate single-index and dual-index stores, and test 100,000 to 10 million rows with sampled exact references. Evaluate the design's 98% dense recall gate and judged quality tolerances with paired confidence intervals. Continue to block release on temporal, permission or evidence failures.
