# Evaluating retrieval and evidence models

The [December 23 live results](Model-Evaluation-Results.md) cover compatibility, smoke, core, the combined pipeline and a frozen holdout. The offline baseline below is unchanged.

## Decision to make

Choose an embedding model for indexing and query encoding, a reranker for search, and a decision model for each of two judgments. Keep a local BM25 path as the reference and fallback. The [shortlist](../EVAL_SHORTLISTS.md) defines the candidate IDs. The [catalog snapshot](model-catalog.json) records the 9 embedding, 8 decision and 7 reranking IDs found in OpenRouter's public catalogs on December 23, 2026. The original shortlist is unchanged. For example, the catalog lists `openai/text-embedding-3-small` at $0.02 per million input tokens.

The [offline results](model-evaluation.json) measure local retrieval on the [assembled corpus](Mixed-Corpus.md). No live model scores are included. A model's appearance in the catalog does not prove that a particular account or provider can serve it. No model has been selected for production.

## Run the comparison

Use Bun from the repository root. The runner uses separate in-memory case inputs and never changes the service database. The first command checks public model catalogs without an API key or a paid request. The second measures the local baseline and rewrites the offline report. The third prints the cost forecast without making requests.

```powershell
bun --no-env-file scripts/evaluate-models.ts --check-network
bun --no-env-file scripts/evaluate-models.ts --baseline
bun --no-env-file scripts/evaluate-models.ts --tier smoke
```

### Enable access from a Windows workspace

In a local Codex session that accepts [permission profiles](https://learn.chatgpt.com/docs/permissions), add a named profile in `$HOME\.codex\config.toml`. Merge the feature into an existing `[features]` table. Select the profile for the project or session. If you want the profile to apply across projects, put `default_permissions = "kg-openrouter"` at the top of the user configuration before any tables. Do not mix profiles with legacy sandbox settings.

```toml
[features]
network_proxy = true

[permissions.kg-openrouter]
extends = ":workspace"

[permissions.kg-openrouter.network]
enabled = true

[permissions.kg-openrouter.network.domains]
"openrouter.ai" = "allow"
```

Start a new task with that profile and run the network check **inside the task**. The active proxy enforces the domain restriction. Managed Work or device policies may override local configuration. In that case ask the administrator to allow HTTPS to `openrouter.ai` for local command execution, or run the benchmark directly in a regular PowerShell terminal that already has access. Keep `OPENROUTER_API_KEY` in the ignored `.env` or process environment. The live runner explicitly reads that variable. The offline baseline and network check need no credentials.

### Paid runs

A live run sends actual questions and the selected source text to OpenRouter. First check the input forecast and the account spending limit. The request cap is a hard count. Actual charges depend on provider usage. The following two examples are alternatives for starting the evaluation.

```powershell
# Compatibility probe with one QA case and one existing relationship
bun --no-env-file scripts/evaluate-models.ts --tier smoke --probe --live --max-calls 41

# Full smoke matrix across all shortlisted models
bun --no-env-file scripts/evaluate-models.ts --tier smoke --live --max-calls 453
```

Use `--models` with comma-separated IDs to screen specific candidates or retry affected models. Without `--pipeline` they run independently. Use `--pipeline` with one model per chosen family to measure interactions. This example previews one possible combination. Append `--live --max-calls 113` to run it for one pass over the new core cases (27 indexing requests, 81 online requests and five update judgments, 113 total).

```powershell
$models = "openai/text-embedding-3-small,mongodb/rerank-3-lite,typesafe/jev-1.16"
bun --no-env-file scripts/evaluate-models.ts --tier core --split new --models $models --pipeline
bun --no-env-file scripts/evaluate-models.ts --tier expanded --split strict --models $models --pipeline --repeat 5
```

Use `--repeat N` for latency studies. Each model embeds a case's documents once, then re-encodes the question and repeats the selected online steps. The first attempt alone contributes to quality. New invocations start fresh. Use `--split new` to avoid processing earlier tiers again. Each live report in `data/model-evaluation/` contains the inputs' digest, settings, per-case scores or ordered indices, HTTP statuses, timings and accounting. It excludes credentials, question text, source text and raw provider responses. A failed or incomplete sweep exits with code 2. The runner stops on authentication, payment, permission, rate-limit or network failures. Do not nominate an incomplete variant from its successful subset.

Each live invocation also creates a private `.progress.ndjson` file beside its final JSON report. The header identifies the plan and input digest. Each subsequent line records one case across variants, with that case's samples, predictions and online timings plus cumulative requests and failures. The runner stops if a checkpoint cannot be written. The last line can be incomplete after an interruption, and requests for an unfinished case may be absent. **A new invocation does not resume automatically.** Account for any unrecorded requests before retrying.

To reproduce the tables offline, pass one or more final report paths to the summary command. For example, this prints the latest completed file in PowerShell.

```powershell
$report = Get-ChildItem -LiteralPath 'data/model-evaluation' -Filter '*.json' |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
bun --no-env-file scripts/summarize-models.ts $report.FullName
```

The command checks the workload digest, shortlist, plan, counts and scores against the local corpus. It reports dense-only and fused results separately, omits probes and incomplete variants from quality rankings, and retains their timing and accounting. Keep reports with the corpus and catalog used to produce them.

## Evaluation sequence

| Stage | Cases and controls | Decision |
| --- | --- | --- |
| Compatibility | One QA case plus one EMERGE claim. Check schema support, dimensions, metering and authorization. | Fix adapter issues or mark unsupported. A probe cannot rank quality. |
| Smoke | All 13 QA cases and three existing EMERGE claims. Test all 24 models independently. | Check valid response rate, context limits, cost and severe regressions. Keep diverse contenders. |
| Core | 40 QA cases and eight existing claims cumulatively. The new split adds 27 questions and five claims. | Compare matched outcomes and select up to two candidates per family plus local fallbacks. Keep any accuracy, latency or cost frontier leader. |
| Combination | On core, compare finalists with and without reranking, then add shadow decisions to each promising configuration. | Freeze IDs, text preparation, thresholds, candidate depth and deadlines before confirmation. |
| Confirmation | Expanded adds 28 QA cases and eight existing claims. The strict split excludes two questions with shared bridge evidence. | Report the new cases separately. Review individual losses. Repeat at realistic concurrency before rollout. |

The main comparison works on source sections, independent of model-generated graph drafts. It tests the quality of selecting evidence. It cannot measure final answer accuracy, extraction correctness or production graph latency. For a follow-up, freeze one fully reviewed publication, repeat the same queries through `/v1/ask` and compare citation support, temporal answers, correct abstentions and end-to-end latency. Use identical snapshots, scope grants, plans, semantic budgets and candidate limits. No results with changed visibility or lost conflict evidence qualify.

## How the scores are produced

- **Inputs.** Split MuSiQue on paragraph boundaries and LongMemEval only at dated session starts. Keep titles, timestamps, speakers, full contents and distractors. No corpus crosses a scope. Questions and section text define requests. Scoring verifies independent section offsets against the keys. Each case has at most seven candidates. Use a larger distractor pool in a separate scale study.
- **Embeddings.** Index one scope per batch using native output width, then make a separate query request. Validate vector shape, indices, norm and dimensions. Measure exact cosine ranking and reciprocal rank fusion with BM25 at constant 60. The contextual Perplexity model receives the scope's ordered sections as one document and a separate query. Include output width when assessing index memory. Compare shorter supported dimensions in a later controlled experiment.
- **Rerankers.** Give every independent model the same complete BM25-ordered list, including zero-match candidates. Stable ties retain input order. Require a complete permutation, so an omitted candidate cannot count as a successful response. In a pipeline, use the fused order when an embedder is present.
- **Retrieval metrics.** Exclude abstentions from passage metrics. Report macro recall, complete support, reciprocal rank and binary nDCG at 1, 2 and 4. Prioritize MuSiQue complete support at 4 and LongMemEval session recall at 2. A good first hit can miss an intermediate hop. Complete live runs include matched deltas versus BM25 and 95% percentile intervals from 2,000 deterministic paired question resamples. These small, selected sets are regression evidence. Do not infer population-level superiority.
- **Evidence sufficiency.** Use Mastra's boolean classifier on the question and the top three sections. The scoring proxy is positive when the question is answerable and all annotated supporting sections are present. Score abstentions as negative even when a partial clue is present. Four-hop questions cannot meet this proxy with just three distinct supporting slots. Compare decisions on the same BM25 evidence first. In a pipeline the candidate evidence can change, so report that result separately. Review disagreements manually because alternative evidence may exist.
- **Relationship changes.** Build a readable prior triple only from the starting graph. Ask whether the new passage shows the relationship ended or was replaced. Compare to EMERGE `Deprecate` versus `Exists` for the 16 seeded claims. The other operations need separate extraction and entity-linking evaluations. No classifier updates the graph.
- **Decision metrics.** Record Brier score, 10-bin expected calibration error, precision, recall, false-positive rate and accuracy at 0.5. Report coverage and accuracy on probabilities at most 0.2 or at least 0.8. Compare against always accepting evidence and never retiring a relationship. Count false acceptances on abstentions explicitly. Keep the scores in shadow mode until a separately labeled calibration set supports threshold selection.
- **Latency and cost.** Rotate the starting model by case, use serial requests for an uncontended comparison and record all attempts. Measure p50, p95 and p99 for successful requests by stage and for the full online QA path. Document embedding and update judgments are separate. Use at least 100 measured requests per finalist for exploratory p95 and 1,000 for p99 before setting service targets. The default evaluation timeout is 15 seconds, adjustable with `--timeout-ms`. Repeat the final test under the service's tighter deadline. Record billed dollars, reported subtotal, token-based estimates and online dollars per 1,000 queries separately. Missing billing data stays unknown.
- **Selection.** Exclude broken adapters and review any false retirement, withheld conflict or scope violation. Among viable variants, first compare the primary evidence metrics and decision errors, then p95 and cost. Prefer the cheaper and faster configuration when quality differences are inconclusive. Require a repeatable improvement on the frozen holdout before changing defaults.

## Initial measurements

| Cumulative tier | QA cases | Eligible prior claims | BM25 MuSiQue all hops at 4 | BM25 LongMemEval recall at 2 | Independent HTTP requests | Estimated input cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Smoke | 13 | 3 | 2/6 | 100.0% | 453 | $0.038 |
| Core | 40 | 8 | 3/18 | 96.3% | 1,384 | $0.168 |
| Expanded | 68 | 16 | 8/30 | 96.7% | 2,372 | $0.313 |

The expanded set contains 60 answerable questions and eight abstentions. On the 28 new questions, BM25 recovered every hop in 5 of 12 MuSiQue cases and achieved 97.2% LongMemEval recall at 2. With the shared bridges excluded, MuSiQue was 5 of 10. The strict subset is too small to establish a winner.

Cost forecasts use the [embedding](https://openrouter.ai/api/v1/embeddings/models), [decision](https://openrouter.ai/api/v1/models?output_modalities=decisions) and [rerank](https://openrouter.ai/api/v1/models?output_modalities=rerank) catalog rates and roughly four UTF-16 units per token. They count one pass per model, including decision instructions. They exclude extraction, output charges, routing overhead, minimums and retries. Pipeline forecasts use BM25 as a proxy for the evidence length until the upstream model runs. Estimates may differ from billed charges. A live run requires the operator's selected request budget.

## Interfaces

The runtime uses [Mastra Classifier](https://mastra.ai/reference/classifier/classifier) with a boolean adapter for [OpenRouter Decisions](https://openrouter.ai/docs/api/api-reference/decisions/submit-a-decisions-request). AI SDK reranking sends one [OpenRouter rerank request](https://openrouter.ai/docs/api/api-reference/rerank/create-rerank) per candidate list inside the Mastra workflow. The service and harness share embedding validation and the [OpenRouter embeddings interface](https://openrouter.ai/docs/api_reference/embeddings). See [Ask](../docs/Ask.md) for the opt-in flags and fallback behavior.
