# expanded-new-1798056052885.json

expanded / new · 28 questions · 8 prior claims · 1 pass · 120/120 requests sent · 15000 ms timeout

Input digest `9e1da6d96c237834fa08ccd9e48c8e3877f35d29ed753ebebe094e1a8fac19bf`

Quality includes only complete variants, using the first pass.

| Variant | Status | Native dimensions | Attempts / planned | Failed cases | Failed attempts |
| --- | --- | --- | --- | --- | --- |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | Complete | 3072 | 120/120 | 0 | — |

## Retrieval

Paired changes vs BM25 include 95% bootstrap intervals where available. Fusion combines BM25 and dense ranks.

| Variant | n | MuSiQue all@4 | Δ [95%] | n | LongMemEval recall@2 | Δ [95%] | n | Overall nDCG@4 | Δ [95%] |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BM25 | 12 | 0.417 | — | 12 | 0.972 | — | 24 | 0.881 | — |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 (dense only) | 12 | 0.583 | 0.167 [-0.250, 0.583] | 12 | 0.972 | 0.000 [0.000, 0.000] | 24 | 0.924 | 0.043 [-0.035, 0.118] |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 (fused) | 12 | 0.500 | 0.083 [0.000, 0.250] | 12 | 0.972 | 0.000 [0.000, 0.000] | 24 | 0.902 | 0.021 [-0.016, 0.059] |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 (final) | 12 | 0.500 | 0.083 [-0.167, 0.333] | 12 | 0.972 | 0.000 [0.000, 0.000] | 24 | 0.940 | 0.059 [0.014, 0.109] |

## Evidence sufficiency at 0.5

| Variant | n | Positives | Brier | ECE | Accuracy | FP | Missed | False accepts / abstentions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BM25 + always sufficient | 28 | 14 | 0.500 | 0.500 | 0.500 | 14 | 0 | 4/4 |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | 28 | 15 | 0.110 | 0.131 | 0.857 | 0 | 4 | 0/4 |

## Relationship deprecation at 0.5

| Variant | n | Positives | Brier | ECE | Accuracy | FP | Missed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Never deprecate | 8 | 3 | 0.375 | 0.375 | 0.625 | 0 | 3 |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | 8 | 3 | 0.098 | 0.149 | 0.875 | 1 | 0 |

## Successful latency in ms

Each cell shows n / p50 / p95 / p99. Online QA excludes indexing and deprecation.

| Variant | Online QA | index | query | rerank | sufficient | deprecate |
| --- | --- | --- | --- | --- | --- | --- |
| BM25 | 28 / 0.10 / 0.62 / 0.65 | — | — | — | — | — |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | 28 / 774.02 / 1135.00 / 1434.87 | 28 / 401.52 / 483.75 / 611.86 | 28 / 212.58 / 336.60 / 411.32 | 28 / 253.32 / 351.67 / 398.14 | 28 / 290.74 / 469.38 / 943.54 | 8 / 202.70 / 584.31 / 584.31 |

## Cost in USD

Coverage counts reported costs over attempts. Input estimates use planned tokens and metered tokens respectively at catalog rates. Online cost excludes indexing and deprecation.

| Variant | Coverage | Reported subtotal | Billed total | Planned input | Metered input estimate | Online / 1k QA |
| --- | --- | --- | --- | --- | --- | --- |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | 120/120 | 0.0198994 | 0.0198994 | 0.0214704 | 0.0198994 | 0.126209 |

## Strict subset quality

Reused predictions for 26 questions and 8 prior claims. Timing and costs above cover the full run.

### Retrieval

Paired changes vs BM25 include 95% bootstrap intervals where available. Fusion combines BM25 and dense ranks.

| Variant | n | MuSiQue all@4 | Δ [95%] | n | LongMemEval recall@2 | Δ [95%] | n | Overall nDCG@4 | Δ [95%] |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BM25 | 10 | 0.500 | — | 12 | 0.972 | — | 22 | 0.909 | — |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 (dense only) | 10 | 0.600 | 0.100 [-0.300, 0.500] | 12 | 0.972 | 0.000 [0.000, 0.000] | 22 | 0.926 | 0.017 [-0.056, 0.091] |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 (fused) | 10 | 0.600 | 0.100 [0.000, 0.300] | 12 | 0.972 | 0.000 [0.000, 0.000] | 22 | 0.918 | 0.008 [-0.026, 0.043] |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 (final) | 10 | 0.600 | 0.100 [-0.200, 0.400] | 12 | 0.972 | 0.000 [0.000, 0.000] | 22 | 0.953 | 0.043 [0.003, 0.096] |

### Evidence sufficiency at 0.5

| Variant | n | Positives | Brier | ECE | Accuracy | FP | Missed | False accepts / abstentions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BM25 + always sufficient | 26 | 14 | 0.462 | 0.462 | 0.538 | 12 | 0 | 4/4 |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | 26 | 15 | 0.117 | 0.150 | 0.846 | 0 | 4 | 0/4 |

### Relationship deprecation at 0.5

| Variant | n | Positives | Brier | ECE | Accuracy | FP | Missed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Never deprecate | 8 | 3 | 0.375 | 0.375 | 0.625 | 0 | 3 |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | 8 | 3 | 0.098 | 0.149 | 0.875 | 1 | 0 |
