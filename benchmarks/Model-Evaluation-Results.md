# OpenRouter evidence evaluation

**December 23, 2026** · Bun 1.3.13 on Windows · [Method and reproduction](Model-Evaluation.md)

**Keep the current defaults.** Gemini Embedding 2 is the strongest embedding candidate for further testing. Cohere Rerank 5 Fast improved ordering but added latency and did not improve strict complete support over fusion. Keep it opt-in. Liquid D1.3 stays in shadow mode. These are evidence-selection results. No production index, graph data or model settings changed.

## Confirmation

The [frozen holdout tables](model-results/Confirmation.md) include paired 95% intervals, decision scores, per-stage timings and costs. Two of the 28 new questions reused bridge evidence. The strict subset excludes both. LongMemEval recall@2 stayed at 97.2% for all methods on 12 answerable questions.

| Method | All new MuSiQue, complete@4 | Strict MuSiQue, complete@4 | Strict nDCG@4, 22 answerable questions |
| --- | ---: | ---: | ---: |
| BM25 | 5/12 | 5/10 | 0.909 |
| Gemini dense | 7/12 | 6/10 | 0.926 |
| Gemini fused with BM25 | 6/12 | 6/10 | 0.918 |
| Fused then Cohere Fast | 6/12 | 6/10 | 0.953 |

The final ordering gained two strict cases and lost one against BM25. The paired change was +10 percentage points (95% interval −20 to +40). In the lost three-hop case ending in `3c3e1f`, the Titian bridge fell from fourth after fusion to sixth after reranking. Dense retrieval also lost the four-hop case ending in `3aff46` by placing the required city fifth. Fusion restored it. The small sample and uneven gains do not establish a reliable improvement in complete support.

Liquid falsely accepted none of the 13 insufficient evidence sets, including four abstentions. It missed four of 15 sufficient sets (two preference questions, a knowledge update and a multi-session question). On 28 questions Brier was 0.110 and ECE was 0.131. It caught all three retirements but falsely retired one of five retained claims (Brier 0.098, ECE 0.149). The [EMERGE example](emerge-expanded.jsonl) for Smaiylov ends the position-held statement while retaining its inverse officeholder statement. The model scored the latter 0.643. The original labels stand pending review.

The online path including shadow decisions took **774 / 1,135 / 1,435 ms** at p50/p95/p99 across 28 questions and cost **$0.1262 per 1,000 queries**, excluding indexing and retirement decisions. These measurements exclude the service and answer generation. The native 3,072-dimensional comparison does not establish quality at the service's default width of 1,024.

## Request and cost accounting

| Completed comparison | Requests | Estimated input USD | Provider-reported USD |
| --- | ---: | ---: | ---: |
| Smoke | 427 | 0.037786 | 0.038969 |
| Independent core | 366 | 0.047352 | 0.044246 |
| Core pipeline | 113 | 0.019209 | 0.018004 |
| Expanded confirmation | 120 | 0.021470 | 0.019899 |
| Total | 1,026 | 0.125817 | 0.121118 |

The two saved probes sent 43 requests and targeted diagnostics sent six more. Across those and the completed comparisons, 1,068 of 1,075 requests had a reported cost, totaling $0.122139. A separate interrupted smoke attempt left no final report. The full 411-request allowance for that attempt counts toward the approved 1,500 cap, so at most 1,486 requests were sent. The all-in charge is unknown. No further runs are scheduled.

## Screening

All 24 IDs appeared in OpenRouter's public catalogs. Of these, 22 passed the first [compatibility probe](model-results/Compatibility.md). Gemini Decision 2 returned an additional numeric confidence. The adapter now validates that optional field and continues to score the `noul` probability. Gemini passed both tasks on recheck. The free NVIDIA 8B embedder returned HTTP 400 with a degraded-function error and also timed out. It has no quality score. This is separate from the NVIDIA 1B embedder and the 8B decision and reranking models.

All 23 available models finished [smoke](model-results/Smoke.md) on 13 questions and three prior relationships. The shortlist for fresh core cases balances the two evidence metrics, ranking quality, error counts, latency and cost. These observations motivated screening only.

| Family | Advanced | Why |
| --- | --- | --- |
| Embedding | Perplexity v1 4B, OpenAI 3 Large, Gemini Embedding 2 | Perplexity and OpenAI reached 3/6 complete MuSiQue answers after fusion against 2/6 for BM25. Perplexity had a 207 ms online p95. OpenAI led fused nDCG@4 at 0.916. Gemini led dense-only nDCG@4 at 0.947 and dropped from 4/6 to 2/6 after fusion. |
| Decision | Liquid D1.3, NVIDIA Nemotron 3.5 Decision 8B, Perplexity Decider Flash free | Liquid had the lowest sufficiency Brier score (0.078). NVIDIA had the lowest retirement Brier (0.001) and a 218 ms sufficiency p95. Neither falsely accepted evidence. The free model had a 191 ms online p95 and missed the one retirement. |
| Reranking | MongoDB 3, Cohere 5 Fast and Pro, NVIDIA Nemotron 3.5 Rerank 8B | All four reached 4/6 with full LongMemEval recall. MongoDB was fastest by median among these four. Fast cost $0.0373 per 1,000 online queries. Pro and NVIDIA led nDCG@4 at 0.963 and 0.967, although NVIDIA's 1,717 ms p95 exceeded the service's default 1,500 ms per-call deadline. |

All comparisons use a single serial pass, natural vector widths and a 15-second evaluation deadline per call. Primary metrics count all required MuSiQue hops in the first four sections and mean LongMemEval session recall in the first two. Abstentions are scored separately. The tables report observed p50, p95 and p99 with sample counts. At these sizes the high percentiles often equal the maximum. They are unsuitable for service targets.

## Choosing the pipeline on fresh core cases

All ten [core contenders](model-results/Core.md) completed 27 new questions and, where applicable, five new relationship judgments. The 24 answerable questions split equally across datasets. Each retrieval variant scored 94.4% LongMemEval recall@2, identical to BM25.

* **Embedding.** Gemini Embedding 2 recovered all MuSiQue hops for 9/12 with dense vectors alone, 6/12 after fusion and 1/12 with BM25 alone. Dense-only improved by 66.7 percentage points over BM25 (paired 95% interval +41.7 to +91.7). Both other embedders reached 6/12 dense and 3/12 fused. The Gemini query path had a 276 ms p95 and cost $0.00654 per 1,000 queries, excluding document indexing.
* **Reranking.** NVIDIA scored 8/12 and Cohere Fast and Pro scored 7/12. NVIDIA gained one question over Fast (paired interval 0 to +25 percentage points). Fast had a lower p95 (319 vs 809 ms) and cost less ($0.0578 vs $0.1457 per 1,000 queries). Both Cohere variants recovered the same additional cases, so Fast advanced.
* **Decisions.** On fixed BM25 evidence, Liquid D1.3 missed one positive and falsely accepted none, scoring 26/27 with Brier 0.039 and ECE 0.133. NVIDIA missed three and the free Perplexity model missed three and falsely accepted one. Liquid and NVIDIA made all five correct retirement decisions. NVIDIA had the better retirement Brier score (0.007 vs 0.012). Five judgments are too few to establish a separate retirement winner. Liquid advanced for both tasks.

The [combined core run](model-results/Pipeline.md) recovered 7/12 after reranking, compared with 6/12 before reranking and 9/12 with dense scoring alone. It gained six cases over BM25 and lost none. With the new top three sections, 17 questions had complete annotated support. Liquid missed three and falsely accepted none. The full online path took 761/1,110/1,288 ms at p50/p95/p99 (27 queries) and cost $0.1178 per 1,000 queries.

## Frozen confirmation protocol

Run `--tier expanded --split new --pipeline` with `google/gemini-embedding-2,cohere/rerank-5-fast,liquid/d1.3` for one pass at 15,000 ms per call. Use the unmodified question and section preparation, 3,072-dimensional cosine scoring, reciprocal rank fusion with BM25 at constant 60, all candidates for reranking, the top three for sufficiency and a 0.5 threshold for both shadow judgments. Score BM25, dense, fused and reranked orders from the same cases. Treat dense-only as the primary embedding comparison and report any regressions caused by fusion or reranking. Report both the 28 new questions and the strict 26-question subset that removes shared bridges, with all eight existing relationships. Derive the strict scores from the same predictions without another paid run. No tuning on these cases.
