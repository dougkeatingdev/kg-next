# smoke-all-1798055514403.json

smoke / all · 1 question · 1 prior claim · 1 pass · 40/41 requests sent · 15000 ms timeout

Input digest `317534365d98991c521f159f13f912efa50a9d979cd5f2e6bac1de3e6e595863`

Compatibility probe only. Quality excluded.

| Variant | Status | Native dimensions | Attempts / planned | Failed cases | Failed attempts |
| --- | --- | --- | --- | --- | --- |
| cohere/embed-5-pro | Complete | 2048 | 2/2 | 0 | — |
| cohere/embed-5-fast | Complete | 2048 | 2/2 | 0 | — |
| perplexity/pplx-embed-v1-4b | Complete | 2560 | 2/2 | 0 | — |
| nvidia/nemotron-3.5-embed-1b | Complete | 2048 | 2/2 | 0 | — |
| google/gemini-embedding-2 | Complete | 3072 | 2/2 | 0 | — |
| perplexity/pplx-embed-v2-context-9b | Complete | 2048 | 2/2 | 0 | — |
| openai/text-embedding-3-small | Complete | 1536 | 2/2 | 0 | — |
| nvidia/nemotron-3.5-embed-8b:free | Incomplete | — | 1/2 | 1 | index HTTP 400 × 1 |
| openai/text-embedding-3-large | Complete | 3072 | 2/2 | 0 | — |
| openai/gpt-6-luna-decisions | Complete | — | 2/2 | 0 | — |
| liquid/d1.3 | Complete | — | 2/2 | 0 | — |
| microsoft/microsoft-decision-1.1 | Complete | — | 2/2 | 0 | — |
| nvidia/nemotron-3.5-decision-8b | Complete | — | 2/2 | 0 | — |
| celeris/celeris-1.1-decision | Complete | — | 2/2 | 0 | — |
| perplexity/pplx-decider-flash-v1.3:free | Complete | — | 2/2 | 0 | — |
| typesafe/jev-1.16 | Complete | — | 2/2 | 0 | — |
| google/gemini-decision-2 | Incomplete | — | 2/2 | 2 | sufficient HTTP 200 × 1, deprecate HTTP 200 × 1 |
| mongodb/rerank-3-lite | Complete | — | 1/1 | 0 | — |
| mongodb/rerank-3 | Complete | — | 1/1 | 0 | — |
| cohere/rerank-5-pro | Complete | — | 1/1 | 0 | — |
| cohere/rerank-5-fast | Complete | — | 1/1 | 0 | — |
| qwen/qwen3-reranker-0.6b | Complete | — | 1/1 | 0 | — |
| nvidia/nemotron-3.5-rerank-8b | Complete | — | 1/1 | 0 | — |
| qwen/qwen3-reranker-8b | Complete | — | 1/1 | 0 | — |

## Successful latency in ms

Each cell shows n / p50 / p95 / p99. Online QA excludes indexing and deprecation.

| Variant | Online QA | index | query | sufficient | deprecate | rerank |
| --- | --- | --- | --- | --- | --- | --- |
| BM25 | 1 / 0.06 / 0.06 / 0.06 | — | — | — | — | — |
| cohere/embed-5-pro | 1 / 253.44 / 253.44 / 253.44 | 1 / 2124.18 / 2124.18 / 2124.18 | 1 / 252.24 / 252.24 / 252.24 | — | — | — |
| cohere/embed-5-fast | 1 / 180.26 / 180.26 / 180.26 | 1 / 350.58 / 350.58 / 350.58 | 1 / 179.80 / 179.80 / 179.80 | — | — | — |
| perplexity/pplx-embed-v1-4b | 1 / 184.13 / 184.13 / 184.13 | 1 / 224.47 / 224.47 / 224.47 | 1 / 183.69 / 183.69 / 183.69 | — | — | — |
| nvidia/nemotron-3.5-embed-1b | 1 / 285.90 / 285.90 / 285.90 | 1 / 450.21 / 450.21 / 450.21 | 1 / 285.51 / 285.51 / 285.51 | — | — | — |
| google/gemini-embedding-2 | 1 / 223.71 / 223.71 / 223.71 | 1 / 324.18 / 324.18 / 324.18 | 1 / 223.09 / 223.09 / 223.09 | — | — | — |
| perplexity/pplx-embed-v2-context-9b | 1 / 172.70 / 172.70 / 172.70 | 1 / 180.74 / 180.74 / 180.74 | 1 / 172.35 / 172.35 / 172.35 | — | — | — |
| openai/text-embedding-3-small | 1 / 256.09 / 256.09 / 256.09 | 1 / 316.86 / 316.86 / 316.86 | 1 / 255.72 / 255.72 / 255.72 | — | — | — |
| nvidia/nemotron-3.5-embed-8b:free | 0 / — / — / — | 0 / — / — / — | 0 / — / — / — | — | — | — |
| openai/text-embedding-3-large | 1 / 302.18 / 302.18 / 302.18 | 1 / 370.10 / 370.10 / 370.10 | 1 / 301.65 / 301.65 / 301.65 | — | — | — |
| openai/gpt-6-luna-decisions | 1 / 185.48 / 185.48 / 185.48 | — | — | 1 / 185.36 / 185.36 / 185.36 | 1 / 232.04 / 232.04 / 232.04 | — |
| liquid/d1.3 | 1 / 185.50 / 185.50 / 185.50 | — | — | 1 / 185.42 / 185.42 / 185.42 | 1 / 205.08 / 205.08 / 205.08 | — |
| microsoft/microsoft-decision-1.1 | 1 / 328.62 / 328.62 / 328.62 | — | — | 1 / 328.55 / 328.55 / 328.55 | 1 / 271.08 / 271.08 / 271.08 | — |
| nvidia/nemotron-3.5-decision-8b | 1 / 162.08 / 162.08 / 162.08 | — | — | 1 / 162.01 / 162.01 / 162.01 | 1 / 198.18 / 198.18 / 198.18 | — |
| celeris/celeris-1.1-decision | 1 / 155.15 / 155.15 / 155.15 | — | — | 1 / 155.06 / 155.06 / 155.06 | 1 / 138.88 / 138.88 / 138.88 | — |
| perplexity/pplx-decider-flash-v1.3:free | 1 / 100.82 / 100.82 / 100.82 | — | — | 1 / 100.75 / 100.75 / 100.75 | 1 / 117.03 / 117.03 / 117.03 | — |
| typesafe/jev-1.16 | 1 / 154.87 / 154.87 / 154.87 | — | — | 1 / 154.80 / 154.80 / 154.80 | 1 / 177.42 / 177.42 / 177.42 | — |
| google/gemini-decision-2 | 0 / — / — / — | — | — | 0 / — / — / — | 0 / — / — / — | — |
| mongodb/rerank-3-lite | 1 / 198.27 / 198.27 / 198.27 | — | — | — | — | 1 / 198.15 / 198.15 / 198.15 |
| mongodb/rerank-3 | 1 / 198.13 / 198.13 / 198.13 | — | — | — | — | 1 / 198.02 / 198.02 / 198.02 |
| cohere/rerank-5-pro | 1 / 256.48 / 256.48 / 256.48 | — | — | — | — | 1 / 256.40 / 256.40 / 256.40 |
| cohere/rerank-5-fast | 1 / 241.17 / 241.17 / 241.17 | — | — | — | — | 1 / 241.07 / 241.07 / 241.07 |
| qwen/qwen3-reranker-0.6b | 1 / 206.59 / 206.59 / 206.59 | — | — | — | — | 1 / 206.52 / 206.52 / 206.52 |
| nvidia/nemotron-3.5-rerank-8b | 1 / 1236.29 / 1236.29 / 1236.29 | — | — | — | — | 1 / 1236.20 / 1236.20 / 1236.20 |
| qwen/qwen3-reranker-8b | 1 / 237.71 / 237.71 / 237.71 | — | — | — | — | 1 / 237.58 / 237.58 / 237.58 |

## Cost in USD

Coverage counts reported costs over attempts. Input estimates use planned tokens and metered tokens respectively at catalog rates. Online cost excludes indexing and deprecation.

| Variant | Coverage | Reported subtotal | Billed total | Planned input | Metered input estimate | Online / 1k QA |
| --- | --- | --- | --- | --- | --- | --- |
| cohere/embed-5-pro | 2/2 | 0.00004488 | 0.00004488 | 0.00004764 | 0.00004488 | 0.00336 |
| cohere/embed-5-fast | 2/2 | 0.00003344 | 0.00003344 | 0.00003176 | 0.00003344 | 0.0024 |
| perplexity/pplx-embed-v1-4b | 2/2 | 0.0000117 | 0.0000117 | 0.00001191 | 0.0000117 | 0.00087 |
| nvidia/nemotron-3.5-embed-1b | 2/2 | 0.00000606 | 0.00000606 | 0.000005955 | 0.00000606 | 0.00048 |
| google/gemini-embedding-2 | 2/2 | 0.0000728 | 0.0000728 | 0.0000794 | 0.0000728 | 0.0056 |
| perplexity/pplx-embed-v2-context-9b | 2/2 | 0.00004692 | 0.00004692 | 0.00004764 | 0.00004692 | 0.0036 |
| openai/text-embedding-3-small | 2/2 | 0.0000077 | 0.0000077 | 0.00000794 | 0.0000077 | 0.00058 |
| nvidia/nemotron-3.5-embed-8b:free | 0/1 | unknown | unknown | 0 | unknown | unknown |
| openai/text-embedding-3-large | 2/2 | 0.00005005 | 0.00005005 | 0.00005161 | 0.00005005 | 0.00377 |
| openai/gpt-6-luna-decisions | 2/2 | 0.0000653 | 0.0000653 | 0.0000428 | 0.0000653 | 0.0374 |
| liquid/d1.3 | 2/2 | 0.00000826 | 0.00000826 | 0.00000856 | 0.00000826 | 0.00512 |
| microsoft/microsoft-decision-1.1 | 2/2 | 0.000016716 | 0.000016716 | 0.000017976 | 0.000016716 | 0.010332 |
| nvidia/nemotron-3.5-decision-8b | 2/2 | 0.000026796 | 0.000026796 | 0.000017976 | 0.000026796 | 0.015582 |
| celeris/celeris-1.1-decision | 2/2 | 0.000002268 | 0.000002268 | 0.000001712 | 0.000002268 | 0.001316 |
| perplexity/pplx-decider-flash-v1.3:free | 2/2 | 0 | 0 | 0 | 0 | 0 |
| typesafe/jev-1.16 | 2/2 | 0.000019089 | 0.000019089 | 0.000008988 | 0.000019089 | 0.010584 |
| google/gemini-decision-2 | 0/2 | unknown | unknown | 0.0000428 | unknown | unknown |
| mongodb/rerank-3-lite | 1/1 | 0.0000102 | 0.0000102 | 0.00000792 | 0.0000102 | 0.0102 |
| mongodb/rerank-3 | 1/1 | 0.0000255 | 0.0000255 | 0.0000198 | 0.0000255 | 0.0255 |
| cohere/rerank-5-pro | 1/1 | 0.00002485 | 0.00002485 | 0.0000198 | 0.00002485 | 0.02485 |
| cohere/rerank-5-fast | 1/1 | 0.00001068 | 0.00001068 | 0.00000792 | 0.00001068 | 0.01068 |
| qwen/qwen3-reranker-0.6b | 1/1 | 0.0001918 | 0.0001918 | 0.0000792 | 0.0001918 | 0.1918 |
| nvidia/nemotron-3.5-rerank-8b | 1/1 | 0.0000282 | 0.0000282 | 0.0000198 | 0.0000282 | 0.0282 |
| qwen/qwen3-reranker-8b | 1/1 | 0.0001918 | 0.0001918 | 0.0000792 | 0.0001918 | 0.1918 |

# smoke-all-1798055674216.json

smoke / all · 1 question · 1 prior claim · 1 pass · 3/4 requests sent · 15000 ms timeout

Input digest `317534365d98991c521f159f13f912efa50a9d979cd5f2e6bac1de3e6e595863`

Compatibility probe only. Quality excluded.

| Variant | Status | Native dimensions | Attempts / planned | Failed cases | Failed attempts |
| --- | --- | --- | --- | --- | --- |
| google/gemini-decision-2 | Complete | — | 2/2 | 0 | — |
| nvidia/nemotron-3.5-embed-8b:free | Incomplete | — | 1/2 | 1 | index HTTP 400 × 1 |

## Successful latency in ms

Each cell shows n / p50 / p95 / p99. Online QA excludes indexing and deprecation.

| Variant | Online QA | sufficient | deprecate | index | query |
| --- | --- | --- | --- | --- | --- |
| BM25 | 1 / 0.08 / 0.08 / 0.08 | — | — | — | — |
| google/gemini-decision-2 | 1 / 392.45 / 392.45 / 392.45 | 1 / 392.26 / 392.26 / 392.26 | 1 / 130.70 / 130.70 / 130.70 | — | — |
| nvidia/nemotron-3.5-embed-8b:free | 0 / — / — / — | — | — | 0 / — / — / — | 0 / — / — / — |

## Cost in USD

Coverage counts reported costs over attempts. Input estimates use planned tokens and metered tokens respectively at catalog rates. Online cost excludes indexing and deprecation.

| Variant | Coverage | Reported subtotal | Billed total | Planned input | Metered input estimate | Online / 1k QA |
| --- | --- | --- | --- | --- | --- | --- |
| google/gemini-decision-2 | 2/2 | 0.0000483 | 0.0000483 | 0.0000428 | 0.0000483 | 0.0289 |
| nvidia/nemotron-3.5-embed-8b:free | 0/1 | unknown | unknown | 0 | unknown | unknown |
