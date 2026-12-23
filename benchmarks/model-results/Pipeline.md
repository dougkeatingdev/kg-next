# core-new-1798055991755.json

core / new · 27 questions · 5 prior claims · 1 pass · 113/113 requests sent · 15000 ms timeout

Input digest `9b405def3f3e426b34489b56304941b48632c0de68896e87fdbd6d8ab729cb8e`

Quality includes only complete variants, using the first pass.

| Variant | Status | Native dimensions | Attempts / planned | Failed cases | Failed attempts |
| --- | --- | --- | --- | --- | --- |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | Complete | 3072 | 113/113 | 0 | — |

## Retrieval

Paired changes vs BM25 include 95% bootstrap intervals where available. Fusion combines BM25 and dense ranks.

| Variant | n | MuSiQue all@4 | Δ [95%] | n | LongMemEval recall@2 | Δ [95%] | n | Overall nDCG@4 | Δ [95%] |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BM25 | 12 | 0.083 | — | 12 | 0.944 | — | 24 | 0.778 | — |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 (dense only) | 12 | 0.750 | 0.667 [0.417, 0.917] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.961 | 0.182 [0.097, 0.277] |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 (fused) | 12 | 0.500 | 0.417 [0.167, 0.667] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.915 | 0.136 [0.074, 0.201] |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 (final) | 12 | 0.583 | 0.500 [0.250, 0.833] | 12 | 0.944 | 0.000 [0.000, 0.000] | 24 | 0.932 | 0.154 [0.083, 0.234] |

## Evidence sufficiency at 0.5

| Variant | n | Positives | Brier | ECE | Accuracy | FP | Missed | False accepts / abstentions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BM25 + always sufficient | 27 | 12 | 0.556 | 0.556 | 0.444 | 15 | 0 | 3/3 |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | 27 | 17 | 0.080 | 0.203 | 0.889 | 0 | 3 | 0/3 |

## Relationship deprecation at 0.5

| Variant | n | Positives | Brier | ECE | Accuracy | FP | Missed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Never deprecate | 5 | 2 | 0.400 | 0.400 | 0.600 | 0 | 2 |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | 5 | 2 | 0.012 | 0.099 | 1.000 | 0 | 0 |

## Successful latency in ms

Each cell shows n / p50 / p95 / p99. Online QA excludes indexing and deprecation.

| Variant | Online QA | index | query | rerank | sufficient | deprecate |
| --- | --- | --- | --- | --- | --- | --- |
| BM25 | 27 / 0.13 / 0.68 / 0.78 | — | — | — | — | — |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | 27 / 760.61 / 1109.97 / 1288.33 | 27 / 396.99 / 723.69 / 745.80 | 27 / 220.03 / 420.23 / 481.72 | 27 / 237.54 / 324.30 / 373.20 | 27 / 253.26 / 490.12 / 605.70 | 5 / 165.53 / 169.85 / 169.85 |

## Cost in USD

Coverage counts reported costs over attempts. Input estimates use planned tokens and metered tokens respectively at catalog rates. Online cost excludes indexing and deprecation.

| Variant | Coverage | Reported subtotal | Billed total | Planned input | Metered input estimate | Online / 1k QA |
| --- | --- | --- | --- | --- | --- | --- |
| google/gemini-embedding-2 + cohere/rerank-5-fast + liquid/d1.3 | 113/113 | 0.0180043 | 0.0180043 | 0.0192093 | 0.0180043 | 0.117801 |
