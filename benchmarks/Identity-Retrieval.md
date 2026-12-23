# Retrieval with temporal identity links

**December 23, 2026** · Bun 1.3.13 · embedded SurrealDB 4.1.5 · Windows x64 · Ryzen 9 7900X

An active redirect previously made every text query in the authorized interval scan the full eligible fact set. Indexed searches now start with the original text and vector indexes and reconcile competing assertions for the selected facts. The graph still defaults to `exact`. For a trial where top-ten recall matters, start with `dual` and a `fixed` budget of 320 candidates. Validate that setting with the intended encoder and workload.

## Synthetic comparison

The table covers **unfiltered** searches. Each cell reports median and p95 latency in milliseconds for `Graph.query`. The current revision uses HNSW in `dual` mode. Older revisions use DiskANN. Recall is the mean fraction of the exact full-vector top ten recovered, based on canonical fact IDs. Open the linked measurements for per-query recall, single-index runs, route counts and subject-filtered results.

| Facts | Seed | Candidate setting | Plan | Current p50 / p95 | Earlier p50 / p95 | Current / earlier recall |
| ---: | ---: | ---: | --- | ---: | ---: | ---: |
| [2,500](identity-2500.json) | 1703 | — | Exact | 295.8 / 329.0 | 368.8 / 436.0 | Reference |
| 2,500 | 1703 | 320 | Dual fixed | 60.0 / 69.6 | 93.8 / 103.7 | 100% / 100% |
| 2,500 | 1703 | 320 | Dual adaptive | 40.5 / 101.8 | 68.0 / 150.4 | 100% / 100% |
| [10,000](identity-10000.json) | 731 | — | Exact | 1,190.1 / 1,296.4 | 1,179.8 / 1,557.3 | Reference |
| 10,000 | 731 | 320 | Dual fixed | 85.1 / 107.0 | 102.1 / 137.6 | 100% / 100% |
| 10,000 | 731 | 320 | Dual adaptive | 68.2 / 137.7 | 102.4 / 212.3 | 99% / 99% |
| [10,000](identity-10000-paired.json) | 731 | 512 | Dual fixed | 103.7 / 110.9 | 126.0 / 149.4 | 100% / 100% |
| 10,000 | 731 | 512 | Dual adaptive | 72.6 / 152.2 | 93.3 / 203.9 | 99% / 99% |
| [10,000](identity-10000-wide.json) | 1703 | 512 | Dual fixed | 104.9 / 129.7 | 128.0 / 133.0 | 100% / 100% |
| 10,000 | 1703 | 512 | Dual adaptive | 71.5 / 94.9 | 94.2 / 101.8 | 99% / 99% |

At 10,000 facts with seed 731 and a 320-candidate setting, the fixed dual plan reconciled 320 versions on each broad read. The adaptive plan started with 160, widened on four of ten probes per snapshot and reconciled 288 versions per query on average, including retries. This lowered the current median and increased p95. One expected top-ten result was missing per 100 results on each snapshot. The subject-filtered fixture contained 100 eligible versions. Direct scoring under the adaptive policy took 17.3 ms at the current median, compared with 49.4 ms for fixed dual search.

Increasing the adaptive setting from 320 to 512 on seed 731 raised the starting pool from 160 to 256. It reduced widening to one query per snapshot and left recall at 99%. A separate 512-candidate run on seed 1703 also reached 99% with adaptive sizing. Fixed sizing recovered every reference hit in all four runs. No native query required an error fallback. All 6,708 overlapping results from the 6,720 comparisons against the exact plan had matching proofs.

These are in-memory retrieval measurements on synthetic clustered vectors with injected local encoders. Timings exclude HTTP, remote inference, ingestion and index building. The 2,500-fact run has 12 probes per cell. The 10,000-fact runs have 10 per cell, so p95 is the slowest observation. Production latency and question-answering accuracy remain unmeasured.

## How it works

1. Pin the knowledge revision, catalog, valid interval and permitted scopes. Expand subject filters and exact endpoint lookups through applicable redirects.
2. Retrieve native lexical and prefix-vector candidates from each authorized surface. Use full-dimensional cosine scores for ranking. A publication racing the current index forces a retry on the historical surface at the original revision with the same query vector.
3. Determine which original storage keys could compete for each canonical fact. For a single-valued predicate this requires all equivalent subjects with the same predicate and qualifiers. For set-valued relationships it also requires equivalent objects, combined only within a shared time window.
4. Load those assertions and withdrawals, apply the authorized redirects, and resolve authority and disputes before ranking. Discard unrelated intervals introduced by the additional rows. Keep the original assertions and redirect citations in the proof.
5. For paths, expand only the reachable endpoints at each step. Query the incoming or outgoing relation index, reconcile the candidates and preserve the common effective interval. The service caps visits and frontier reads at 200 each per path request. A partial path response cannot establish absence.

`fixed` starts at the larger of the requested result limit and the configured candidate count per domain. Both policies can double the pool up to 2,048 if the candidate lists are saturated and too few eligible hits survive.

`adaptive` first checks whether a subject-filtered semantic request fits within 128 original versions. A 129th row disqualifies the direct route. For broad native queries the initial target is the largest of 128, eight times the result limit and half the candidate setting rounded up. With a subject selector the target is the larger of 128 and four times the limit. The initial pool stays within the configured candidate count unless the requested result limit is larger.

Adaptive search widens if a returned winner came from the final quarter of a full prefix shortlist or if a late candidate's full-vector score is within 0.002 below the dense cutoff. These retries stop at twice the baseline or result limit, whichever is larger, up to 2,048. The signals are heuristics and cannot guarantee full recall. `retrieval.reconciled` counts versions processed across completed passes. `expandedSlots` counts additional keys considered on the final pass, including keys with no stored assertion.

Exact scoring remains available for projected fact digests, unsafe vector prefixes, strict coverage checks with possibly suppressed pending rows and failed native scans. Excessive identity expansion returns HTTP 413. The limits are 25,000 distinct raw keys, 25,000 reconciled versions per pass, and bounded work for identity expansion. The service does not silently discard competitors.

## Reproduce

Run these commands from the project root. Each starts an isolated in-memory graph, publishes synthetic facts and redirects on both endpoints, issues a correction and waits for index compaction. The benchmark rotates plan order, uses 512 indexed dimensions out of 1,024, and checks the source and identity evidence of returned hits. Where the indexed and reference lists overlap, their full proof objects must match. No credentials or external data are needed.

```powershell
bun --no-env-file scripts/benchmark-identity.ts --rows 2500 --queries 12 --seed 1703
bun --no-env-file scripts/benchmark-identity.ts --rows 10000 --queries 10 --seed 731 --candidates 320
bun --no-env-file scripts/benchmark-identity.ts --rows 10000 --queries 10 --seed 731 --candidates 512
bun --no-env-file scripts/benchmark-identity.ts --rows 10000 --queries 10 --seed 1703 --candidates 512
```
