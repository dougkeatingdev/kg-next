# Decision models and rerankers in kg-next

**Architecture proposal · December 23, 2026**

**Scope** — Bun, TypeScript, Mastra, embedded SurrealDB and OpenRouter. This design preserves a single Windows executable and the ability to answer locally without credentials. It proposes no new default model.

## Recommended design

**Let SurrealDB establish which evidence is eligible. Let a reranker reorder a small, approved search result. Use a decision model to measure whether the selected evidence answers the whole question.** Keep those operations independently selectable. The backend owns every action that follows a score.

Start by evaluating a single rerank call on text searches where it can change the result. Measure sufficiency in shadow mode, where the probability has no effect on the answer. Evaluate changes to existing relationships separately in the document review workflow. Defer model-driven routing, graph pruning and automatic abstention until each has its own labeled comparison.

The [local smoke measurements](../benchmarks/model-results/Smoke.md) explain this order. Several rerankers recovered all required passages for four of six multi-hop questions, compared with two for BM25. The lowest observed reranker p95 was about 282 ms across only 13 queries. The [consensus design](../SurrealDB-Consensus-Architecture.md#evaluation-and-rollout) proposes 180 ms at p95 for the entire reranked evidence path. Keep remote scoring opt-in while measuring this gap.

| Design question | Read |
| --- | --- |
| Which candidates can move and how do proofs survive selection? | [Reranking and evidence selection](Reranking.md) |
| Which questions should classifiers answer, and what may change? | [Decision gates](Retrieval-and-Governance.md#decision-gates) |
| How are provider calls and data access controlled? | [Provider behavior](../README.md#provider-behavior) and [access and restore](../README.md#access-and-restore) |
| Which experiments inform deployment decisions? | [Model evaluation results](../benchmarks/Model-Evaluation-Results.md) |
| Which request fields work now? | [Ask the graph](Ask.md) |

## Current implementation and proposed changes

| Boundary | Implemented today | Proposed next step |
| --- | --- | --- |
| Request | [HTTP](../src/http.ts) resolves grants and reader snapshots. [Graph.ask](../src/graph.ts) binds the graph and catalog. | Capture the scoring policy revision and a shared deadline with the existing request context. |
| Planning | The [Mastra workflow](../src/ask.ts) interprets a question locally or with a chat model, then validates the plan. | Keep the planner. Measure route suggestions against the broad plan offline before changing retrieval. |
| Retrieval | [Collection](../src/ask-retrieval.ts) performs text search, lookup or directed traversal. [Search](../src/search.ts) fuses lexical and semantic ranks. | Retain exact-match provenance explicitly through composition. Record candidate coverage before reranking. |
| Composition | Opt-in reranking changes search order. Optional chat synthesis selects candidate IDs. A decision can score evidence in shadow mode or abstain under an explicitly enabled, calibrated gate. | Introduce a comparison mode for reranking, protect exact matches through selection, and budget each operation separately. |
| Review | [Document staging](Identity-Ingestion.md) supports reviewed entity bindings and optional deprecation flags. [Schema alignment](Schema-Governance.md) can request advisory chat or embeddings. | Evaluate identity and schema advice as separate tasks. |
| Measurement | The [evaluation harness](../benchmarks/Model-Evaluation.md) compares individual models and pipelines over source sections. | Replay identical authorized graph snapshots, then measure realistic load. Separate evidence quality from final answer accuracy. |

## Request flow

The following is the proposed policy inside the existing workflow. Both branches that return evidence pass through final authorization. A failed grant check terminates the request at any stage.

```mermaid
flowchart TD
    A["Authorize and pin graph revision"] --> B["Validate plan and valid time"]
    B --> C["Retrieve and reconcile evidence"]
    C --> D{"Ambiguity, dispute or empty result?"}
    D -->|Yes| E["Preserve required status and evidence"]
    D -->|No| F{"Eligible text search with budget?"}
    F -->|Yes| G["Score movable candidates once"]
    F -->|No| H["Keep deterministic order"]
    G -->|Valid and enabled| I["Apply verified permutation"]
    G -->|Failure or shadow| H
    H --> J["Select complete evidence bundles"]
    I --> J
    J --> K{"Measure sufficiency?"}
    K -->|Yes| L["Record shadow judgment"]
    K -->|No| M["Render claims and citations locally"]
    L --> M
    E --> M
    M --> N["Recheck grant and return"]
```

1. **Bind both clocks.** Knowledge revision K selects what the graph knew. The half-open valid interval selects when those facts applied. Resolve request time once, pin the catalog before planning and check inferred dates against explicit dates. Reuse K, scopes and interval for every alternate search. Readers supply an opaque snapshot. Only administrators can directly select a revision or knowledge timestamp.
2. **Resolve evidence locally.** Apply visibility, identity, temporal overlap, authority, withdrawals and dispute handling. A candidate is one fact or a complete path over a common interval, with identity links and source witnesses attached. Keep original evidence objects local.
3. **Spend inference selectively.** First distinguish missing candidates from poor ordering. Only the latter can be repaired by reranking. The provider receives rendered statements and returns positions. If chat synthesis is requested, validate its IDs against the post-ranking candidate set. Decide sufficiency against the final selection, including every required hop.
4. **Return a verifiable answer.** Local rendering derives each claim, period and citation from the accepted graph objects. A model cannot generate a citation, move an interval or resolve a dispute. A newly published correction affects a later read. A revoked grant stops the current one.
5. **Keep writes separate.** Review recommendations do not enter the answer workflow or the publication transaction. An authorized editor submits a new, validated command against the checked graph revision. The publisher remains the only path to a graph change.

## Component ownership

| Component | Owns | Permitted output |
| --- | --- | --- |
| Service and embedded graph | Authentication, scopes, both clocks, removal checks, schema and reconciliation | Authorized evidence, status and scope-safe citations |
| Mastra workflow | Step order, validated planning, collection and composition | A result for the pinned request |
| Retrieval and embedding | Exact matching, BM25, vector candidates, full-vector scoring, fusion and bounded expansion | Ordered fact candidates and coverage metadata |
| Reranker | Relative relevance within a fixed list | One permutation of submitted positions |
| Mastra classifier | A fixed question about supplied evidence | A probability for the requested task, or an unavailable result |
| Local policy | Budgets, fallback, selection limits, review routing and audit | An allowed action with a reason |
| Publisher and governance | Reviewed changes, catalog rules, stale-base rejection and replay | A committed revision or a rejection |

## Architectural choices

**Keep one workflow and two narrow adapters.** Mastra already orchestrates interpret, retrieve and compose. Its [Classifier](https://mastra.ai/reference/classifier/classifier) fits fixed questions. Its [RAG retrieval utilities](https://mastra.ai/reference/rag/retrieval) also support scorer-based reranking. Keep the installed AI SDK rerank operation inside Mastra for now. It already conveys a complete list to OpenRouter in one request and preserves original positions. Reconsider another adapter only after it passes the same duplicate, ordering, cancellation and accounting tests. No additional vector store, agent loop or server is required.

**Keep the service boundary stable.** The first release uses the existing [ask contract](../src/ask-contracts.ts). The caller can request capabilities, while the server selects approved model IDs. Keep structured query, path, schema view and export semantics independent of these scores. An older client that requests no evidence models keeps the same local behavior. A server-side experiment must never silently enable document transfer for a local request.

**Preserve the single-binary path.** Bundle orchestration and adapters with the service. Keep secrets and graph data outside the executable. OpenRouter inference requires connectivity. A future local scorer can implement the same input and output contract, with independent latency, packaging, model licensing and calibration checks. Ship no required model weights or sidecar in the first release.

**Avoid a second source of truth.** Keep probabilities and ordered indices out of graph assertions, embeddings and catalog labels. Swapping a reranker requires a policy and evaluation change. Swapping an embedding model also requires matching document and query encodings and a validated index migration. Never compare a new query encoder to old document vectors solely because their widths match.

## What to implement first

Start with the evidence boundary and its tests. Carry an explicit exact-match marker, measure pre-ranking coverage, add shared deadline checks and validate the final selected IDs. Then compare the unchanged baseline with a shadow permutation on identical candidates. Enable applied reranking only for a tested query class. Keep sufficiency observation and asynchronous review on independent release schedules. See the [calibration requirements](Retrieval-and-Governance.md#decision-gates) before activating a gate.
