

# Embedding

| OpenRouter model ID | $/1M tokens | Latency | Evaluation purpose |
|---|---:|---:|---|
| **`cohere/embed-5-pro`** | $0.12 | 224ms | Ingestion quality reference |
| **`cohere/embed-5-fast`** | $0.08 | 122ms | Low-latency query embedding |
| **`perplexity/pplx-embed-v1-4b`** | $0.03 | 200ms | Cost and dimensional flexibility |
| **`nvidia/nemotron-3.5-embed-1b`** | $0.015 | 639ms | Local deployment candidate |
| **`google/gemini-embedding-2`** | $0.20* | 286ms* | Multimodal quality challenger |
| `perplexity/pplx-embed-v2-context-9b` | $0.12 | 120ms | Contextual document retrieval |
| `openai/text-embedding-3-small` | $0.01 | — | Inexpensive baseline |
| `nvidia/nemotron-3.5-embed-8b:free` | Free | — | Larger open-weight reference |
|  `openai/text-embedding-3-large` | $0.13 | — | Matryoshka quality reference |

# Decisions


| OpenRouter model ID | $/1M tokens | Latency | Evaluation purpose |
|---|---:|---:|---|
| **`openai/gpt-6-luna-decisions`** | $0.10 | 198ms | Quality reference |
| **`liquid/d1.3`** | $0.02 | 117ms | Balanced production candidate |
| **`microsoft/microsoft-decision-1.1`** | $0.042 | 152ms | Confidence calibration |
| **`nvidia/nemotron-3.5-decision-8b`** | $0.042 | 376ms | Local deployment candidate |
| `celeris/celeris-1.1-decision` | $0.004 | 325ms | Hosted cost-efficiency baseline |
| `perplexity/pplx-decider-flash-v1.3:free` | Free | 243ms | Free experimentation |
|  `typesafe/jev-1.16` | $0.021* | — | Low-cost, parallel decision processing |
|  `google/gemini-decision-2` | $0.10 | — | Advanced reasoning and long-context decisions |

# Rerank


| OpenRouter model ID | $/1M tokens | Latency | Evaluation purpose |
|---|---:|---:|---|
| **`mongodb/rerank-3-lite`** | $0.02 | 158ms | Balanced production candidate |
| **`mongodb/rerank-3`** | $0.05 | 324ms | Voyage quality reference |
| **`cohere/rerank-5-pro`** | $0.05 | 304ms | Complex retrieval quality |
| **`cohere/rerank-5-fast`** | $0.02 | 370ms | Cost-efficient challenger |
| **`qwen/qwen3-reranker-0.6b`** | $0.20 | 323ms | Lightweight local deployment |
| **`nvidia/nemotron-3.5-rerank-8b`** | $0.05 | 2,000ms | Advanced local deployment |
| `qwen/qwen3-reranker-8b` | $0.20 | 363ms | Open-weight quality reference |
