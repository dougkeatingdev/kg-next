# core-new-1798055870505.json

core / new · 27 questions · 5 prior claims · 1 pass · 366/366 requests sent · 15000 ms timeout

Input digest `9b405def3f3e426b34489b56304941b48632c0de68896e87fdbd6d8ab729cb8e`

Quality includes only complete variants, using the first pass.

| Variant | Status | Native dimensions | Attempts / planned | Failed cases | Failed attempts |
| --- | --- | --- | --- | --- | --- |
| perplexity/pplx-embed-v1-4b | Complete | 2560 | 54/54 | 0 | — |
| openai/text-embedding-3-large | Complete | 3072 | 54/54 | 0 | — |
| google/gemini-embedding-2 | Complete | 3072 | 54/54 | 0 | — |
| liquid/d1.3 | Complete | — | 32/32 | 0 | — |
| nvidia/nemotron-3.5-decision-8b | Complete | — | 32/32 | 0 | — |
| perplexity/pplx-decider-flash-v1.3:free | Complete | — | 32/32 | 0 | — |
| mongodb/rerank-3 | Complete | — | 27/27 | 0 | — |
| cohere/rerank-5-fast | Complete | — | 27/27 | 0 | — |
| cohere/rerank-5-pro | Complete | — | 27/27 | 0 | — |
| nvidia/nemotron-3.5-rerank-8b | Complete | — | 27/27 | 0 | — |

## Retrieval

Paired changes vs BM25 include 95% bootstrap intervals where available. Fusion combines BM25 and dense ranks.

| Variant | n | MuSiQue all@4 | Δ [95%] | n | LongMemEval recall@2 | Δ [95%] | n | Overall nDCG@4 | Δ [95%] |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BM25 | 12 | 0.083 | — | 12 | 0.944 | — | 24 | 0.778 | — |
| perplexity/pplx-embed-v1-4b (dense only) | 12 | 0.500 | 0.417 [0.167, 0.667] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.894 | 0.116 [0.050, 0.188] |
| perplexity/pplx-embed-v1-4b (fused, final) | 12 | 0.250 | 0.167 [0.000, 0.417] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.846 | 0.068 [0.015, 0.128] |
| openai/text-embedding-3-large (dense only) | 12 | 0.500 | 0.417 [0.167, 0.667] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.911 | 0.132 [0.064, 0.210] |
| openai/text-embedding-3-large (fused, final) | 12 | 0.250 | 0.167 [0.000, 0.417] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.851 | 0.073 [0.026, 0.128] |
| google/gemini-embedding-2 (dense only) | 12 | 0.750 | 0.667 [0.417, 0.917] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.961 | 0.182 [0.097, 0.277] |
| google/gemini-embedding-2 (fused, final) | 12 | 0.500 | 0.417 [0.167, 0.667] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.915 | 0.136 [0.074, 0.201] |
| mongodb/rerank-3 (final) | 12 | 0.500 | 0.417 [0.167, 0.667] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.916 | 0.138 [0.076, 0.204] |
| cohere/rerank-5-fast (final) | 12 | 0.583 | 0.500 [0.250, 0.833] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.932 | 0.154 [0.083, 0.234] |
| cohere/rerank-5-pro (final) | 12 | 0.583 | 0.500 [0.250, 0.833] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.934 | 0.155 [0.085, 0.232] |
| nvidia/nemotron-3.5-rerank-8b (final) | 12 | 0.667 | 0.583 [0.333, 0.833] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.945 | 0.167 [0.088, 0.255] |

## Evidence sufficiency at 0.5

| Variant | n | Positives | Brier | ECE | Accuracy | FP | Missed | False accepts / abstentions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BM25 + always sufficient | 27 | 12 | 0.556 | 0.556 | 0.444 | 15 | 0 | 3/3 |
| liquid/d1.3 | 27 | 12 | 0.039 | 0.133 | 0.963 | 0 | 1 | 0/3 |
| nvidia/nemotron-3.5-decision-8b | 27 | 12 | 0.087 | 0.112 | 0.889 | 0 | 3 | 0/3 |
| perplexity/pplx-decider-flash-v1.3:free | 27 | 12 | 0.102 | 0.115 | 0.852 | 1 | 3 | 0/3 |

## Relationship deprecation at 0.5

| Variant | n | Positives | Brier | ECE | Accuracy | FP | Missed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Never deprecate | 5 | 2 | 0.400 | 0.400 | 0.600 | 0 | 2 |
| liquid/d1.3 | 5 | 2 | 0.012 | 0.099 | 1.000 | 0 | 0 |
| nvidia/nemotron-3.5-decision-8b | 5 | 2 | 0.007 | 0.040 | 1.000 | 0 | 0 |
| perplexity/pplx-decider-flash-v1.3:free | 5 | 2 | 0.072 | 0.151 | 0.800 | 0 | 1 |

## Successful latency in ms

Each cell shows n / p50 / p95 / p99. Online QA excludes indexing and deprecation.

| Variant | Online QA | index | query | sufficient | deprecate | rerank |
| --- | --- | --- | --- | --- | --- | --- |
| BM25 | 27 / 0.06 / 0.45 / 0.55 | — | — | — | — | — |
| perplexity/pplx-embed-v1-4b | 27 / 194.35 / 247.67 / 275.23 | 27 / 227.43 / 316.55 / 346.17 | 27 / 193.90 / 247.29 / 274.47 | — | — | — |
| openai/text-embedding-3-large | 27 / 288.19 / 400.14 / 438.91 | 27 / 370.05 / 498.36 / 536.67 | 27 / 287.81 / 399.53 / 438.33 | — | — | — |
| google/gemini-embedding-2 | 27 / 211.03 / 276.25 / 291.25 | 27 / 386.95 / 537.11 / 576.23 | 27 / 210.62 / 275.75 / 290.73 | — | — | — |
| liquid/d1.3 | 27 / 248.78 / 463.21 / 589.51 | — | — | 27 / 248.59 / 462.72 / 589.13 | 5 / 161.98 / 208.41 / 208.41 | — |
| nvidia/nemotron-3.5-decision-8b | 27 / 202.62 / 315.13 / 371.23 | — | — | 27 / 202.23 / 315.03 / 370.84 | 5 / 189.78 / 200.08 / 200.08 | — |
| perplexity/pplx-decider-flash-v1.3:free | 27 / 125.16 / 157.53 / 179.17 | — | — | 27 / 124.96 / 157.11 / 178.79 | 5 / 115.96 / 140.12 / 140.12 | — |
| mongodb/rerank-3 | 27 / 221.84 / 460.26 / 637.82 | — | — | — | — | 27 / 221.48 / 459.67 / 637.16 |
| cohere/rerank-5-fast | 27 / 236.45 / 318.81 / 1139.31 | — | — | — | — | 27 / 236.38 / 318.23 / 1138.80 |
| cohere/rerank-5-pro | 27 / 265.28 / 406.37 / 1248.62 | — | — | — | — | 27 / 264.99 / 405.83 / 1248.02 |
| nvidia/nemotron-3.5-rerank-8b | 27 / 367.41 / 808.98 / 1253.71 | — | — | — | — | 27 / 367.33 / 808.90 / 1253.39 |

## Cost in USD

Coverage counts reported costs over attempts. Input estimates use planned tokens and metered tokens respectively at catalog rates. Online cost excludes indexing and deprecation.

| Variant | Coverage | Reported subtotal | Billed total | Planned input | Metered input estimate | Online / 1k QA |
| --- | --- | --- | --- | --- | --- | --- |
| perplexity/pplx-embed-v1-4b | 54/54 | 0.00219576 | 0.00219576 | 0.00240705 | 0.00219576 | 0.000986667 |
| openai/text-embedding-3-large | 54/54 | 0.00930553 | 0.00930553 | 0.0104306 | 0.00930553 | 0.00383259 |
| google/gemini-embedding-2 | 54/54 | 0.0149846 | 0.0149846 | 0.016047 | 0.0149846 | 0.00654074 |
| liquid/d1.3 | 32/32 | 0.00146956 | 0.00146956 | 0.00155782 | 0.00146956 | 0.0538489 |
| nvidia/nemotron-3.5-decision-8b | 32/32 | 0.00340817 | 0.00340817 | 0.00327142 | 0.00340817 | 0.124154 |
| perplexity/pplx-decider-flash-v1.3:free | 32/32 | 0 | 0 | 0 | 0 | 0 |
| mongodb/rerank-3 | 27/27 | 0.0038011 | 0.0038011 | 0.0040111 | 0.0038011 | 0.140781 |
| cohere/rerank-5-fast | 27/27 | 0.0015602 | 0.0015602 | 0.00160444 | 0.0015602 | 0.0577852 |
| cohere/rerank-5-pro | 27/27 | 0.00358715 | 0.00358715 | 0.0040111 | 0.00358715 | 0.132857 |
| nvidia/nemotron-3.5-rerank-8b | 27/27 | 0.0039335 | 0.0039335 | 0.0040111 | 0.0039335 | 0.145685 |
