# smoke-all-1798055725169.json

smoke / all · 13 questions · 3 prior claims · 1 pass · 427/427 requests sent · 15000 ms timeout

Input digest `8c714b7e793d324e74a2ccc07a54cb18db3051cb602b0bffb3147b92cccce69a`

Quality includes only complete variants, using the first pass.

| Variant | Status | Native dimensions | Attempts / planned | Failed cases | Failed attempts |
| --- | --- | --- | --- | --- | --- |
| cohere/embed-5-pro | Complete | 2048 | 26/26 | 0 | — |
| cohere/embed-5-fast | Complete | 2048 | 26/26 | 0 | — |
| perplexity/pplx-embed-v1-4b | Complete | 2560 | 26/26 | 0 | — |
| nvidia/nemotron-3.5-embed-1b | Complete | 2048 | 26/26 | 0 | — |
| google/gemini-embedding-2 | Complete | 3072 | 26/26 | 0 | — |
| perplexity/pplx-embed-v2-context-9b | Complete | 2048 | 26/26 | 0 | — |
| openai/text-embedding-3-small | Complete | 1536 | 26/26 | 0 | — |
| openai/text-embedding-3-large | Complete | 3072 | 26/26 | 0 | — |
| openai/gpt-6-luna-decisions | Complete | — | 16/16 | 0 | — |
| liquid/d1.3 | Complete | — | 16/16 | 0 | — |
| microsoft/microsoft-decision-1.1 | Complete | — | 16/16 | 0 | — |
| nvidia/nemotron-3.5-decision-8b | Complete | — | 16/16 | 0 | — |
| celeris/celeris-1.1-decision | Complete | — | 16/16 | 0 | — |
| perplexity/pplx-decider-flash-v1.3:free | Complete | — | 16/16 | 0 | — |
| typesafe/jev-1.16 | Complete | — | 16/16 | 0 | — |
| google/gemini-decision-2 | Complete | — | 16/16 | 0 | — |
| mongodb/rerank-3-lite | Complete | — | 13/13 | 0 | — |
| mongodb/rerank-3 | Complete | — | 13/13 | 0 | — |
| cohere/rerank-5-pro | Complete | — | 13/13 | 0 | — |
| cohere/rerank-5-fast | Complete | — | 13/13 | 0 | — |
| qwen/qwen3-reranker-0.6b | Complete | — | 13/13 | 0 | — |
| nvidia/nemotron-3.5-rerank-8b | Complete | — | 13/13 | 0 | — |
| qwen/qwen3-reranker-8b | Complete | — | 13/13 | 0 | — |

## Retrieval

Paired changes vs BM25 include 95% bootstrap intervals where available. Fusion combines BM25 and dense ranks.

| Variant | n | MuSiQue all@4 | Δ [95%] | n | LongMemEval recall@2 | Δ [95%] | n | Overall nDCG@4 | Δ [95%] |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BM25 | 6 | 0.333 | — | 6 | 1.000 | — | 12 | 0.865 | — |
| cohere/embed-5-pro (dense only) | 6 | 0.667 | 0.333 [0.000, 0.667] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.929 | 0.064 [-0.053, 0.184] |
| cohere/embed-5-pro (fused, final) | 6 | 0.500 | 0.167 [0.000, 0.500] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.887 | 0.022 [-0.072, 0.106] |
| cohere/embed-5-fast (dense only) | 6 | 0.500 | 0.167 [-0.333, 0.667] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.915 | 0.050 [-0.076, 0.177] |
| cohere/embed-5-fast (fused, final) | 6 | 0.500 | 0.167 [0.000, 0.500] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.892 | 0.027 [-0.071, 0.117] |
| perplexity/pplx-embed-v1-4b (dense only) | 6 | 0.500 | 0.167 [-0.333, 0.667] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.908 | 0.043 [-0.084, 0.172] |
| perplexity/pplx-embed-v1-4b (fused, final) | 6 | 0.500 | 0.167 [0.000, 0.500] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.887 | 0.022 [-0.072, 0.106] |
| nvidia/nemotron-3.5-embed-1b (dense only) | 6 | 0.500 | 0.167 [-0.333, 0.667] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.927 | 0.062 [-0.022, 0.163] |
| nvidia/nemotron-3.5-embed-1b (fused, final) | 6 | 0.333 | 0.000 [0.000, 0.000] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.900 | 0.035 [0.000, 0.088] |
| google/gemini-embedding-2 (dense only) | 6 | 0.667 | 0.333 [-0.333, 0.833] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.947 | 0.082 [-0.049, 0.218] |
| google/gemini-embedding-2 (fused, final) | 6 | 0.333 | 0.000 [-0.500, 0.500] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.906 | 0.041 [-0.028, 0.112] |
| perplexity/pplx-embed-v2-context-9b (dense only) | 6 | 0.500 | 0.167 [-0.333, 0.667] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.906 | 0.042 [-0.105, 0.181] |
| perplexity/pplx-embed-v2-context-9b (fused, final) | 6 | 0.333 | 0.000 [-0.500, 0.500] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.861 | -0.004 [-0.096, 0.074] |
| openai/text-embedding-3-small (dense only) | 6 | 0.500 | 0.167 [-0.333, 0.667] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.914 | 0.049 [-0.082, 0.180] |
| openai/text-embedding-3-small (fused, final) | 6 | 0.333 | 0.000 [-0.500, 0.500] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.881 | 0.016 [-0.082, 0.110] |
| openai/text-embedding-3-large (dense only) | 6 | 0.500 | 0.167 [-0.333, 0.667] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.939 | 0.075 [-0.020, 0.180] |
| openai/text-embedding-3-large (fused, final) | 6 | 0.500 | 0.167 [-0.333, 0.667] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.916 | 0.051 [-0.024, 0.144] |
| mongodb/rerank-3-lite (final) | 6 | 0.500 | 0.167 [-0.333, 0.667] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.942 | 0.077 [-0.014, 0.182] |
| mongodb/rerank-3 (final) | 6 | 0.667 | 0.333 [-0.333, 0.833] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.951 | 0.087 [-0.014, 0.210] |
| cohere/rerank-5-pro (final) | 6 | 0.667 | 0.333 [-0.333, 0.833] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.963 | 0.098 [-0.021, 0.224] |
| cohere/rerank-5-fast (final) | 6 | 0.667 | 0.333 [-0.333, 0.833] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.949 | 0.084 [-0.021, 0.209] |
| qwen/qwen3-reranker-0.6b (final) | 6 | 0.667 | 0.333 [-0.333, 0.833] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.949 | 0.084 [-0.022, 0.208] |
| nvidia/nemotron-3.5-rerank-8b (final) | 6 | 0.667 | 0.333 [-0.333, 0.833] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.967 | 0.103 [-0.009, 0.227] |
| qwen/qwen3-reranker-8b (final) | 6 | 0.667 | 0.333 [-0.333, 0.833] | 6 | 1.000 | 0.000 [0.000, 0.000] | 12 | 0.939 | 0.074 [-0.066, 0.213] |

## Evidence sufficiency at 0.5

| Variant | n | Positives | Brier | ECE | Accuracy | FP | Missed | False accepts / abstentions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BM25 + always sufficient | 13 | 7 | 0.462 | 0.462 | 0.538 | 6 | 0 | 1/1 |
| openai/gpt-6-luna-decisions | 13 | 7 | 0.200 | 0.214 | 0.769 | 1 | 2 | 0/1 |
| liquid/d1.3 | 13 | 7 | 0.078 | 0.164 | 0.923 | 0 | 1 | 0/1 |
| microsoft/microsoft-decision-1.1 | 13 | 7 | 0.104 | 0.168 | 0.846 | 1 | 1 | 0/1 |
| nvidia/nemotron-3.5-decision-8b | 13 | 7 | 0.094 | 0.178 | 0.923 | 0 | 1 | 0/1 |
| celeris/celeris-1.1-decision | 13 | 7 | 0.152 | 0.215 | 0.769 | 1 | 2 | 0/1 |
| perplexity/pplx-decider-flash-v1.3:free | 13 | 7 | 0.088 | 0.137 | 0.923 | 1 | 0 | 0/1 |
| typesafe/jev-1.16 | 13 | 7 | 0.130 | 0.195 | 0.846 | 1 | 1 | 0/1 |
| google/gemini-decision-2 | 13 | 7 | 0.106 | 0.180 | 0.846 | 0 | 2 | 0/1 |

## Relationship deprecation at 0.5

| Variant | n | Positives | Brier | ECE | Accuracy | FP | Missed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Never deprecate | 3 | 1 | 0.333 | 0.333 | 0.667 | 0 | 1 |
| openai/gpt-6-luna-decisions | 3 | 1 | 0.333 | 0.333 | 0.667 | 0 | 1 |
| liquid/d1.3 | 3 | 1 | 0.023 | 0.115 | 1.000 | 0 | 0 |
| microsoft/microsoft-decision-1.1 | 3 | 1 | 0.003 | 0.030 | 1.000 | 0 | 0 |
| nvidia/nemotron-3.5-decision-8b | 3 | 1 | 0.001 | 0.018 | 1.000 | 0 | 0 |
| celeris/celeris-1.1-decision | 3 | 1 | 0.005 | 0.053 | 1.000 | 0 | 0 |
| perplexity/pplx-decider-flash-v1.3:free | 3 | 1 | 0.166 | 0.244 | 0.667 | 0 | 1 |
| typesafe/jev-1.16 | 3 | 1 | 0.003 | 0.037 | 1.000 | 0 | 0 |
| google/gemini-decision-2 | 3 | 1 | 0.005 | 0.057 | 1.000 | 0 | 0 |

## Successful latency in ms

Each cell shows n / p50 / p95 / p99. Online QA excludes indexing and deprecation.

| Variant | Online QA | index | query | sufficient | deprecate | rerank |
| --- | --- | --- | --- | --- | --- | --- |
| BM25 | 13 / 0.06 / 0.33 / 0.33 | — | — | — | — | — |
| cohere/embed-5-pro | 13 / 209.06 / 442.87 / 442.87 | 13 / 324.50 / 443.61 / 443.61 | 13 / 208.68 / 442.37 / 442.37 | — | — | — |
| cohere/embed-5-fast | 13 / 216.86 / 291.36 / 291.36 | 13 / 310.57 / 5958.70 / 5958.70 | 13 / 216.55 / 290.95 / 290.95 | — | — | — |
| perplexity/pplx-embed-v1-4b | 13 / 188.29 / 207.29 / 207.29 | 13 / 230.61 / 332.35 / 332.35 | 13 / 187.61 / 206.69 / 206.69 | — | — | — |
| nvidia/nemotron-3.5-embed-1b | 13 / 266.09 / 364.32 / 364.32 | 13 / 408.65 / 620.79 / 620.79 | 13 / 265.70 / 363.94 / 363.94 | — | — | — |
| google/gemini-embedding-2 | 13 / 208.36 / 516.24 / 516.24 | 13 / 354.52 / 657.21 / 657.21 | 13 / 207.93 / 515.64 / 515.64 | — | — | — |
| perplexity/pplx-embed-v2-context-9b | 13 / 125.76 / 153.42 / 153.42 | 13 / 182.82 / 370.73 / 370.73 | 13 / 125.17 / 152.83 / 152.83 | — | — | — |
| openai/text-embedding-3-small | 13 / 290.17 / 409.83 / 409.83 | 13 / 319.11 / 565.67 / 565.67 | 13 / 289.80 / 409.49 / 409.49 | — | — | — |
| openai/text-embedding-3-large | 13 / 307.41 / 380.46 / 380.46 | 13 / 391.14 / 452.48 / 452.48 | 13 / 306.88 / 379.84 / 379.84 | — | — | — |
| openai/gpt-6-luna-decisions | 13 / 204.43 / 279.94 / 279.94 | — | — | 13 / 204.36 / 279.54 / 279.54 | 3 / 185.59 / 216.28 / 216.28 | — |
| liquid/d1.3 | 13 / 247.75 / 426.89 / 426.89 | — | — | 13 / 247.50 / 426.35 / 426.35 | 3 / 173.94 / 181.79 / 181.79 | — |
| microsoft/microsoft-decision-1.1 | 13 / 243.53 / 367.30 / 367.30 | — | — | 13 / 243.14 / 367.22 / 367.22 | 3 / 204.51 / 288.25 / 288.25 | — |
| nvidia/nemotron-3.5-decision-8b | 13 / 173.84 / 217.67 / 217.67 | — | — | 13 / 173.64 / 217.59 / 217.59 | 3 / 168.49 / 277.35 / 277.35 | — |
| celeris/celeris-1.1-decision | 13 / 138.30 / 218.09 / 218.09 | — | — | 13 / 138.24 / 218.01 / 218.01 | 3 / 105.49 / 123.59 / 123.59 | — |
| perplexity/pplx-decider-flash-v1.3:free | 13 / 122.99 / 190.92 / 190.92 | — | — | 13 / 122.77 / 190.63 / 190.63 | 3 / 100.31 / 110.49 / 110.49 | — |
| typesafe/jev-1.16 | 13 / 134.91 / 228.02 / 228.02 | — | — | 13 / 134.84 / 227.70 / 227.70 | 3 / 128.48 / 218.13 / 218.13 | — |
| google/gemini-decision-2 | 13 / 257.96 / 522.21 / 522.21 | — | — | 13 / 257.88 / 521.67 / 521.67 | 3 / 235.46 / 244.98 / 244.98 | — |
| mongodb/rerank-3-lite | 13 / 183.61 / 281.58 / 281.58 | — | — | — | — | 13 / 183.33 / 281.48 / 281.48 |
| mongodb/rerank-3 | 13 / 189.12 / 291.59 / 291.59 | — | — | — | — | 13 / 189.02 / 291.53 / 291.53 |
| cohere/rerank-5-pro | 13 / 244.50 / 328.26 / 328.26 | — | — | — | — | 13 / 244.41 / 327.89 / 327.89 |
| cohere/rerank-5-fast | 13 / 233.83 / 294.90 / 294.90 | — | — | — | — | 13 / 233.61 / 294.63 / 294.63 |
| qwen/qwen3-reranker-0.6b | 13 / 247.68 / 1161.98 / 1161.98 | — | — | — | — | 13 / 247.46 / 1161.90 / 1161.90 |
| nvidia/nemotron-3.5-rerank-8b | 13 / 247.52 / 1716.84 / 1716.84 | — | — | — | — | 13 / 247.22 / 1716.29 / 1716.29 |
| qwen/qwen3-reranker-8b | 13 / 294.49 / 2492.59 / 2492.59 | — | — | — | — | 13 / 294.12 / 2492.20 / 2492.20 |

## Cost in USD

Coverage counts reported costs over attempts. Input estimates use planned tokens and metered tokens respectively at catalog rates. Online cost excludes indexing and deprecation.

| Variant | Coverage | Reported subtotal | Billed total | Planned input | Metered input estimate | Online / 1k QA |
| --- | --- | --- | --- | --- | --- | --- |
| cohere/embed-5-pro | 26/26 | 0.00244812 | 0.00244812 | 0.00277524 | 0.00244812 | 0.0036 |
| cohere/embed-5-fast | 26/26 | 0.00180792 | 0.00180792 | 0.00185016 | 0.00180792 | 0.00275077 |
| perplexity/pplx-embed-v1-4b | 26/26 | 0.0006525 | 0.0006525 | 0.00069381 | 0.0006525 | 0.00100154 |
| nvidia/nemotron-3.5-embed-1b | 26/26 | 0.00034215 | 0.00034215 | 0.000346905 | 0.00034215 | 0.000548077 |
| google/gemini-embedding-2 | 26/26 | 0.0044382 | 0.0044382 | 0.0046254 | 0.0044382 | 0.00664615 |
| perplexity/pplx-embed-v2-context-9b | 26/26 | 0.00268008 | 0.00268008 | 0.00277524 | 0.00268008 | 0.00409846 |
| openai/text-embedding-3-small | 26/26 | 0.0004241 | 0.0004241 | 0.00046254 | 0.0004241 | 0.000596923 |
| openai/text-embedding-3-large | 26/26 | 0.00275665 | 0.00275665 | 0.00300651 | 0.00275665 | 0.00388 |
| openai/gpt-6-luna-decisions | 16/16 | 0.0023571 | 0.0023571 | 0.0023126 | 0.0023571 | 0.175138 |
| liquid/d1.3 | 16/16 | 0.00045452 | 0.00045452 | 0.00046252 | 0.00045452 | 0.0342738 |
| microsoft/microsoft-decision-1.1 | 16/16 | 0.000968562 | 0.000968562 | 0.000971292 | 0.000968562 | 0.0731608 |
| nvidia/nemotron-3.5-decision-8b | 16/16 | 0.00110242 | 0.00110242 | 0.000971292 | 0.00110242 | 0.0822845 |
| celeris/celeris-1.1-decision | 16/16 | 0.000097592 | 0.000097592 | 0.000092504 | 0.000097592 | 0.00729969 |
| perplexity/pplx-decider-flash-v1.3:free | 16/16 | 0 | 0 | 0 | 0 | 0 |
| typesafe/jev-1.16 | 16/16 | 0.000569289 | 0.000569289 | 0.000485646 | 0.000569289 | 0.0418934 |
| google/gemini-decision-2 | 16/16 | 0.0023677 | 0.0023677 | 0.0023126 | 0.0023677 | 0.177969 |
| mongodb/rerank-3-lite | 13/13 | 0.0004626 | 0.0004626 | 0.00046242 | 0.0004626 | 0.0355846 |
| mongodb/rerank-3 | 13/13 | 0.0011565 | 0.0011565 | 0.00115605 | 0.0011565 | 0.0889615 |
| cohere/rerank-5-pro | 13/13 | 0.0010869 | 0.0010869 | 0.00115605 | 0.0010869 | 0.0836077 |
| cohere/rerank-5-fast | 13/13 | 0.00048428 | 0.00048428 | 0.00046242 | 0.00048428 | 0.0372523 |
| qwen/qwen3-reranker-0.6b | 13/13 | 0.0055396 | 0.0055396 | 0.0046242 | 0.0055396 | 0.426123 |
| nvidia/nemotron-3.5-rerank-8b | 13/13 | 0.00122595 | 0.00122595 | 0.00115605 | 0.00122595 | 0.0943038 |
| qwen/qwen3-reranker-8b | 13/13 | 0.0055464 | 0.0055464 | 0.0046242 | 0.0055464 | 0.426646 |
