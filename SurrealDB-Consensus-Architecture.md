# Consensus architecture for a bitemporal knowledge graph on SurrealDB

**23 December 2026 · Design baseline for SurrealDB 4.1.5 · Architecture only**

## Decision

**Publish facts immediately. Make semantic search catch up safely.** Use one SurrealDB database per independent graph. A single logical publisher commits the evidence links, new belief, replaced intervals, relations, text search records and outstanding vector work together. A correction invalidates incompatible search entries in that same commit. The retrieval service can answer a precise question immediately, even if the embedding service is down.

There are two independent questions for each request. **Which facts may this person see at the requested time?** Resolve that with deterministic rules. **Which of those facts will help answer the question?** Use exact lookup, lexical and semantic search, graph evidence and calibrated decision models. An approximate search can omit an eligible fact. It must never establish that an ineligible fact is true.

| Decision | Starting point | Revisit when |
|---|---|---|
| Temporal authority | Explicit valid intervals and committed graph revisions on every changing assertion | A workload needs independently writable graphs or a legally exact physical commit clock |
| Schema | Stable typed storage with a versioned domain vocabulary | A stable predicate dominates traffic enough to justify a dedicated projection |
| Search | Per-domain BM25, latest-knowledge HNSW and complete-history DiskANN, 256-dimensional prefixes and 1,024-dimensional rescoring | A single search surface achieves the same quality and latency with less write and memory cost |
| Inference | Local encoder, fast routing and evidence gates online, typed decision models for asynchronous work | A challenger improves held-out quality within the measured latency budget |
| Scale | One region, colocated services, independently scalable inference | Availability objectives, residency or measured contention require a different topology |

**Scope.** The service returns ranked facts, paths and citable evidence. Prose generation is downstream. The initial deployment assumes a mixed current and historical workload with substantial corrections. Corpus size, hardware and load are unspecified. Candidate counts, thresholds, capacity examples and timing targets are experiments. The numbered references document product behavior and research. Publication, policy and serving protocols are proposed application responsibilities.

**Reading guide** · [Decision record](#decision-record) · [System boundaries](#system-boundaries) · [Temporal semantics](#temporal-semantics) · [Storage](#storage-model) · [Schema learning](#schema-policy-and-learning) · [Publication](#publication-and-corrections) · [Retrieval](#retrieval-plans) · [Embeddings](#matryoshka-search) · [Decisions](#type-1-decision-models) · [Indexes](#physical-design) · [Freshness](#vector-freshness-and-races) · [Operations](#reliability-access-and-operations) · [Evaluation](#evaluation-and-rollout)

## Decision record

Three independent proposals were reviewed by ChatGPT, Gemini Neon and Claude Opus 5.6. The agreement covers the following decisions and the safeguards in this document. It does not establish performance on a particular deployment.

| Question | Agreed choice | Why it matters |
|---|---|---|
| How do corrections work? | Close knowledge time and publish new valid segments for **every** learned transition. | Overwriting an effective end changes the answer to an earlier audit. |
| Who orders concurrent changes? | One fenced, microbatching publisher per graph. Check every assumption made before the transaction. | A head conflict protects concurrent commits. It cannot detect a decision prepared against an older slot by itself. |
| How should the schema grow? | Separate versioned semantic definitions from physical optimizations. Combine language and structural evidence. | A genuine new concept can become searchable before it merits a field or table. |
| What is synchronous? | Exact, text, graph, visibility, dense invalidation and the work queue. New vectors may arrive later. | A slow encoder cannot delay a correction or reinstate an old belief. |
| How do access domains interact? | Isolate ranking data. Reconcile all permitted alternatives temporarily at read time. | A private update must not split a public timeline or influence its search order. |
| What gets ranked? | Distinct eligible facts. Preserve assertion versions, supporting segments and proof paths. | Repeating the same fact across fragments must not multiply its score. |
| Which optimizations are optional? | Content-level indexing, binary quantization, deeper inference, custom extensions and physical schema specialization require evidence. | Each can add latency or lose recall in a heavily filtered workload. |

**How to read the consensus.** The architecture uses ChatGPT's explicit revision model, Gemini's structural schema discovery and controlled promotion, and Opus's separation of current and historical retrieval. Peer review changed the original proposals most on stale decisions, vector readiness, authorization and safe removal. The [failure cases](#counterexamples-that-must-pass) are acceptance tests for those choices.

## System boundaries

```mermaid
flowchart TD
    S["Sources and schema submissions"] --> I["Ingest and preserve evidence"]
    I --> E["Extract, normalize and resolve"]
    E --> P["Validate and prepare publication"]
    E --> L["Learn vocabulary from observations"]
    L --> R["Review or auto-approve"]
    R --> P
    P --> T["Atomic graph publication"]
    subgraph DB["SurrealDB"]
      T --> A["Evidence, assertions and catalog"]
      T --> B["Arcs, text and eligibility"]
      T --> C["Revision ledger and outbox"]
      B --> X["Ready vector entries"]
    end
    C --> W["Build embeddings and reconcile"]
    W -->|Revalidate| X
    W --> L
    Q["Query with scope and time"] --> D["Resolve intent and choose a plan"]
    D --> B
    D --> X
    D --> A
    B --> V["Validate facts and supporting paths"]
    A --> V
    X --> V
    V --> F["Rank and return evidence"]
```

- **Write service.** Captures sources, stages extraction, proposes identity matches and prepares a change against a specific revision. A graph publisher owns the only write path to accepted knowledge. Durable workers compute new embeddings separately.
- **Retrieval service.** Authenticates the caller, binds a temporal view and selects a bounded plan. It asks SurrealDB for ranked IDs, checked paths and short evidence spans. Only approved snippets leave the database for optional reranking.
- **Inference services.** Separate online query capacity from bulk extraction and re-embedding. Keep weights warm, bound queue time and batch compatible work. SurrealML was removed in 4.0. External inference is an intentional deployment choice. [1, 2]
- **Control plane.** Owns schema releases, extraction policies, model versions, calibration and evaluation. An approved catalog change is itself a graph publication. An index rebuild or a model benchmark is operational work and does not change what the graph knew.

SurrealDB Agent Memory distinguishes system, known and valid time. It is a useful optional consumer for conversational recall. This architecture uses the database directly so that user-defined constraints, evidence eligibility and correction boundaries have one authority. Keep any memory projection downstream of the graph and enforce the original user's permissions on recall. [3]

## Temporal semantics

### Two coordinates for every answer

| Coordinate | Meaning | How it is assigned |
|---|---|---|
| **V · valid time** | When the assertion applies in the modeled world | Source-effective dates or an explicit domain rule, preserving original precision and time zone |
| **K · knowledge time** | The committed graph revision at which the service accepted that assertion | A monotonically increasing integer allocated by the graph publisher in the transaction that makes the fact visible |

For a point query, a version qualifies when **valid_from ≤ V < valid_to** and **known_from ≤ K < known_to**. Both intervals are half-open. Use a documented, reserved upper bound of the correct type for open ends in indexed fields. Reject real dates or revisions that collide with it. Preserve the distinction between an open end, an unknown boundary and a bounded estimate. The strict path excludes claims whose applicability cannot be established. A separate exploratory result can identify uncertainty. Model an instantaneous event with its occurrence instant and precision. A zero-length half-open interval would never match.

A source's creation date, its arrival, extraction completion and physical storage timestamps are metadata. Backdating a source changes V only. A late correction always gets a new K. This is the distinction between effective history and the history of what the system believed. [4]

| Question | Valid coordinate | Knowledge coordinate |
|---|---|---|
| Who owns the equipment now? | Request time, captured once | Latest committed revision in the read snapshot |
| Who owned it in April, according to today's corrected record? | April instant or explicit April interval | Latest revision |
| What did we believe in May about April? | The same April instant or interval | Revision visible at the requested May cutoff |
| What changed between two reports? | Fixed business interval | Compare the two reports' saved revisions and return changed segments with evidence |

A date-only input denotes a calendar interval in the specified business time zone. Convert its boundaries to UTC separately. Ask whether a relationship must hold **at any point**, **throughout**, or **at a specified instant** if that distinction changes the answer. For a timeline, split at all eligible boundaries. Never treat a partially covered month as fully covered.

### Mapping a wall clock to a revision

Return the graph ID and K on every write and read. Store one ledger row per successful revision. The revision is the exact transaction-time coordinate. For callers who must not learn about unrelated writes, expose an opaque snapshot token that the service resolves to K. For UTC lookups, record a conservative lower bound just before submission and an upper bound after confirmed commit, including the clock error allowance. Persist the latter as a separate receipt. A recovery reader can bound an unacknowledged commit by the time it first observes the ledger row.

For a UTC cutoff, find the highest revision definitely committed by then and the next revision that could have committed by then. Commit order lets a confirmed later revision certify every predecessor. If those bounds leave ambiguity, report the bracketing revisions. A conservative read may use the definitely committed prefix and disclose the uncertainty. An exact request inside that window must resolve from a saved revision or fail explicitly. Never pretend a timestamp sampled inside an open transaction is its physical commit instant.

Native `VERSION` reads on a versioned SurrealKV store are useful for forensic cross-checks within retention. They do not encode domain validity. SurrealDB also documents that a query with `VERSION` cannot use the k-nearest-neighbor (KNN) index prefilter. Explicit intervals keep historical predicates available to ordinary indexed reads on the selected engine. [5, 6]

## Storage model

Use a database as the default isolation and transaction boundary, grouped into namespaces for administration. Within a graph, use stable record IDs for identity and record links for direct references. A relation record carries the information needed to evaluate an edge during traversal. Use ordinary records for scalar facts so a price or date never needs an artificial graph node. [7, 8]

| Record family | What it owns | Important rule |
|---|---|---|
| **Source revision and passage** | Immutable source ID, content digest, revision, locator, extracted text, offsets, access scope and ingest metadata | Evidence identifies exact bytes or a stable page, row or span. Preserve the original alongside normalized text. |
| **Observation** | A source's raw claim, subject and object mentions, qualifiers, negation, claimed period, extraction provenance and confidence | Preserve disagreement. Observation and acceptance are separate events. |
| **Entity** | Stable opaque identity within a graph | Mutable names, type membership, aliases and identity equivalences are temporal assertions. No current label on an identity anchor may leak into history. |
| **Concept and concept version** | Stable type or predicate ID plus versioned definition, constraints, examples, synonyms, inverse, status and lineage | Resolve the catalog at K and its business-effective rules at V where applicable. |
| **Assertion version** | Subject, predicate, typed value or object ID, qualifier key, both intervals, disposition, policy scope, schema release and resolution rationale | Authoritative unit of accepted knowledge. Exactly one object form. Closing the knowledge interval is the only normal mutation of a version. |
| **Support** | Links an assertion version to exact observations and passages, with support or contradiction polarity | A changed evidence set produces a new assertion version. Freeze the old links. |
| **Arc** | Native relation from subject to object with immutable assertion ID, predicate, scope and both intervals | One authoritative edge per entity-valued version and a disposable latest-knowledge projection. Parallel predicates and historical versions remain distinct. |
| **Search eligibility and lexical row** | Assertion ID, authorized rendering, scope, predicate, both intervals, text, content ID, generation and vector state | Created with the assertion. BM25 can retrieve this row before an embedding is available. |
| **Dense search entry** | Search-row link, copied eligibility fields, normalized prefix and full-payload reference | Only ready vectors enter either ANN index. An invalidation must reach every active index in the same publication. |
| **Embedding payload** | Full vector, visibility and erasure domain, model revision, normalized input fingerprint, rendering recipe and dimension | Reuse identical content only within the same model, visibility and removal constraints. Exclude bookkeeping dates. Keep dates integral to the meaning of an event. |
| **Publication and outbox** | Graph head, revision, source idempotency key, schema and policy references, touched IDs, work items and checkpoints | Separate authoritative revisions from operational jobs. Replaying a job cannot publish a second fact. |

Use schema-enforced tables for the core. Keep source-specific extras in a designated flexible object or a separate schemaless landing table. SurrealDB supports both modes and can enforce endpoint existence on relation creation. Domain type compatibility, temporal overlap and cross-record cardinality still require the publisher. Prohibit ordinary hard deletes on anchors and protect important incoming record links with delete rejection. [7–9]

**Three distinct identities.** A version ID is immutable and unique, even if a single source reports multiple objects for one subject and predicate at the same instant. A semantic fact key combines the authorized canonical subject, predicate meaning, object or normalized typed value, distinguishing qualifiers, polarity and any event identity. The embedding key identifies reusable text. None contains a mutable closure time or a “current” flag. Keep ordered compound access keys separate from identity.

**Evidence granularity.** Render a short assertion with its observed names, predicate definition, discriminating qualifiers and the minimum supporting context. Suppress fields the target access scope cannot see. Split a rendering at any relevant label, scope or meaning change, or use invariant IDs plus separately searched aliases. An alternative passage index can recall unstructured material. A passage hit becomes a factual answer only through an eligible support link. Raw-document mode must be explicit and independently permissioned.

**Conflict scope.** Define a resolution slot by subject, predicate, qualifying dimensions and authority domain. For a single-valued predicate, keep at most one accepted value per slot at each V and K. For a set, include the object in the slot so retracting one member preserves the others. If equally authoritative sources conflict, publish a disputed segment with the alternatives and evidence. Incompatible security domains resolve independently. Reconcile only the domains a caller may read, using the same deterministic precedence rules. A restricted observation must never silently displace a public answer.

## Schema policy and learning

Treat the **physical schema** as a stable integrity boundary and the **domain schema** as versioned data. A user can submit types, inheritance, property types, relationship direction, domain and range, units, cardinality, uniqueness scope, temporal behavior, aliases, authority rules and examples. Validate the submission for cycles where prohibited, incompatible units, ambiguous aliases and unsatisfiable constraints before activation.

| Mode | What is accepted on arrival | What happens to novelty | Who changes the vocabulary |
|---|---|---|---|
| **Fixed** | Only facts conforming to the pinned release, including explicitly authorized mappings | Preserve the source and give a precise rejection or quarantine reason. Never invent a catch-all predicate. | The owner explicitly replaces the pinned release. Automatic changes stay off. |
| **Seeded and evolving** | Existing definitions and approved extensions | Map synonyms to stable IDs. Accumulate genuinely new terms as proposals with examples. | Policy can admit low-risk additions. Protect locked terms, required fields, identity rules and breaking changes. |
| **Learned from data** | Generic observations and provisional concepts, with no user vocabulary required | Discover types and predicates incrementally. Make provisional matches searchable in a clearly marked exploration view. | Automatically promote candidates that pass the configured evidence and quality gates. Review ambiguous or consequential changes. |

### Discovery cycle

1. **Extract observations.** For structured data, profile keys, value distributions, units, joins and nulls. For text, extract mention spans, directed relationships, events, negation and temporal qualifiers. Preserve failed extractions as inspectable evidence. Use a constrained extractor or a larger offline model to propose genuinely new definitions.
2. **Define candidates.** Retrieve candidates using lexical variants and Matryoshka prefixes of definitions and examples. Independently summarize local structure through incident predicates, endpoint types, units, direction, temporal behavior and cardinality. Use neighborhood similarity to propose clusters even when names differ. Recheck matches at full dimension and against counterexamples. Never treat a prefix cluster as a definition.
3. **Canonicalize.** Retrieve a short list of existing concepts. Ask a Type-1 decision model to choose equivalent, narrower, broader, inverse, distinct or uncertain. Validate the direction and constraints deterministically. Keep an explicit unknown option. This extends the extract–define–canonicalize approach to entity types and temporal policies. [10]
4. **Test in shadow.** Count independent evidence families after deduplication. Hold out sources and later arrivals. Compare mapping precision, contradiction rate, type consistency, retrieval coverage and confusion with adjacent concepts. Treat observed cardinality as a hypothesis. Missing values do not prove a field is optional or required.
5. **Promote and replay.** Track raw observations, draft clusters, provisional concepts and approved definitions as separate states. Require support across time windows, a cooldown and stronger evidence for promotion than for retention. Monitor purity and split or retire drifting clusters using a new release. Replay affected observations at a new K with the original valid periods. Only specialize physical tables or indexes after profiling, with a staged backfill, shadow comparison and reversible switch. No model can issue schema changes.

**Starting policy.** A new optional predicate may be automatically admitted after evidence from three independent source families, at least 30 distinct subjects, no hard constraint violations and a passing held-out precision gate. Use a labeled, audited evaluation set and require a one-sided 95% lower precision bound of at least 0.95 for the relevant mapping class. These counts trigger evaluation. For one authoritative feed, allow owner-approved field mappings or a reviewed sample instead of requiring unrelated sources. With no labels, keep the term provisional and sample for review.

**Change example.** A seed defines “owns.” New records say “operates.” A leased machine is the counterexample to a synonym merge. Keep the same machine ID, create an independent operator predicate, and test that owners and operators can differ. If an earlier release conflated them, replay the affected observations as a correction. A historical query still sees the earlier interpretation. A present-day reinterpretation of old evidence must be explicitly requested and labeled.

**Migration and rollback.** Give a semantic split or incompatible unit change new concept IDs and a versioned crosswalk. Keep aliases for true renames. Never destructively merge entities. Publish versioned identity links with evidence, cycle checks and a deterministic representative. Reverse a bad merge or schema release with a compensating publication. Keep prior generations available for pinned readers. A release rollback cannot erase the interval in which the incorrect interpretation was visible.

## Publication and corrections

### The commit boundary

1. **Register the source.** Identify it by graph, source ID, external revision and digest. A repeated revision with a different digest is a source conflict. Preserve original files under immutable object keys, optionally through SurrealDB buckets. Verify object availability before linking. Reconcile orphan uploads independently. [11]
2. **Prepare outside the transaction.** Resolve identities by scoped external keys first, then aliases, neighbors and model-assisted comparison. Propose interval splits, supporting evidence, lexical content and embedding work against a named base revision. Record the versions of all dependencies used. Extraction can proceed concurrently across sources.
3. **Validate the decision, including absence.** In the commit transaction verify publisher ownership and compare the prepared dependency versions with the current slots, neighboring intervals, identity links, catalog, policy and source state. An empty slot is a dependency. Track its persistent generation through deletion and recreation. If the full dependency set cannot be proven, require the same graph head as the prepare step. On mismatch, reprepare. A newer head at transaction start does not itself invalidate a stale decision.
4. **Publish atomically.** Commit the new graph head, ledger, assertion closures, replacement segments, support, current and historical arcs, lexical records, dense invalidations, eligibility states and durable jobs. Recheck interval consistency, endpoint existence, cardinality and request uniqueness. Never defer the closure of an old dense entry to the worker building its replacement. Return the revision receipt after commit.
5. **Recover deterministically.** Repeat a conflicting transaction against a new snapshot with bounded backoff. If a connection breaks after sending a commit, look up the unique publication key before retrying. A deliberate replay under a different interpretation uses a new operation ID linked to the original source.

**One writer role, parallel preparation.** A fencing token is a monotonically increasing publisher generation on the graph head. A failover advances it. Each commit verifies the generation and updates that same head, preventing an old owner from committing after takeover. Every writer of authoritative knowledge, including a schema publisher, follows this protocol. Under SurrealDB's default snapshot isolation, disjoint inserts can otherwise both pass an overlap check. SurrealDS also offers serializable isolation. SurrealKV does not. No extra slot lock is required for ordering when the shared head is used. Dependency checks are still required. [12]

**Microbatch semantics.** Every request in a batch advances visibility at the same K. Establish deterministic input order using declared source revision, stable operation ID and the configured resolution policy. Recheck later operations against already staged changes, including slots initially empty. Resolve overlapping changes into a single final timeline per slot before publication, preserving all observations. Never produce a zero-length knowledge interval inside a batch. Use separate commits if intermediate beliefs must be independently observable.

For capacity planning, divide the mean number of accepted changes in a batch by the mean time the publisher occupies the serial commit stage. For example, 100 changes every 10 ms would give an idealized ceiling of 10,000 changes per second before retries, idle time and other bottlenecks. Measure sustained throughput and the cost of waiting for a batch. Bound both batch size and the oldest queued item's age. For large imports, prepare an isolated generation, catch up intervening changes, then atomically publish its manifest and activation revision. Resolve the manifest at K before reading its data.

### A retroactive correction with two surviving fragments

At revision 40, an authoritative register says **Atlas** owns machine M for all of 2026. At revision 71 a correction establishes **Birch** as owner only from 1 April through 30 June. Assume all dates below are UTC and the predicate has one owner per machine.

| Assertion | Owner | Valid interval | Knowledge interval | Evidence |
|---|---|---|---|---|
| A | Atlas | [1 Jan 2026, 1 Jan 2027) | [40, 71) | Original register |
| B | Atlas | [1 Jan 2026, 1 Apr 2026) | [71, ∞) | Original register, retained left fragment |
| C | Birch | [1 Apr 2026, 1 Jul 2026) | [71, ∞) | Correction |
| D | Atlas | [1 Jul 2026, 1 Jan 2027) | [71, ∞) | Original register, retained right fragment |

| Valid point | At K = 70 | At K = 71 |
|---|---|---|
| 31 March | Atlas | Atlas |
| 1 April | Atlas | Birch |
| 15 May | Atlas | Birch |
| 1 July | Atlas | Atlas |

Only A's knowledge end changes. Its original valid interval is preserved. For a correction spanning multiple old versions, split at the union of old and new boundaries and resolve each elementary interval. Coalesce adjacent pieces only if value, qualifiers, evidence, interpretation, access and knowledge boundaries agree. A retraction with no replacement leaves a gap. Absence of support is different from an explicit negative assertion.

A newly reported real-world change follows the same rule. If a report arrives in August saying an assignment ended in June, July queries made with the old K must still see the former open-ended belief. Closing the original valid period in place would leak the August report into July.

**Future-dated changes need no midnight write.** The latest-K projection holds every knowledge-open segment, including finite-ended, expired and scheduled valid periods. Always evaluate V. Cache “now” answers only through the earliest relevant change to a winning or competing fact. When that boundary cannot be proven, do not cache the final answer.

## Retrieval plans

A request carries graph, authenticated scope, question or structured selector, V, K, result limit, evidence requirements and deadline. An absent time defaults to the captured present and the latest visible revision. Ambiguous dates that would change the answer require clarification or separately labeled interpretations. An explicit time or predicate is a hard constraint.

| Intent | Preferred plan | How to control latency without losing the answer |
|---|---|---|
| Identifier, exact fact or status | Direct record ID or normalized key → eligible slot → evidence | Skip query embedding, decision inference and reranking for unambiguous inputs |
| Timeline, difference, count or exhaustive list | Indexed interval scan and deterministic grouping over the eligible set | Stream or paginate on a stable key and K. Never use approximate top-k to compute a total. |
| Natural-language discovery | Independent BM25 and dense lists, full-vector scoring and rank fusion | Run embedding alongside exact alias and lexical work when a shared K is available |
| Relationship or explanation | Resolve endpoints, then perform directed, predicate-constrained expansion | Use bidirectional search for two known endpoints, and cap fan-out for exploratory searches |
| Sparse or ambiguous match | Broaden soft routing, collect alternatives, then optionally rerank | Spend one additional budgeted pass or return insufficient evidence |
| As-of audit | Apply the same plans to complete history at V and K | Pin exact evidence and interpretation. Use stored ranking receipts where the original ordering is required. |

### One evidence pipeline

```mermaid
flowchart TD
    A["Bind graph, permissions, V and K"] --> B{"Exact or exhaustive?"}
    B -->|Yes| C["Indexed fact or interval read"]
    B -->|No| D["Choose retrieval budget"]
    D --> E["Exact names and BM25"]
    D --> F["Filtered prefix search"]
    F --> G["Full-vector rescoring"]
    E --> H["Resolve visible slots and fuse facts"]
    G --> H
    H --> I["Expand eligible paths if useful"]
    I --> J["Check assertions and evidence"]
    C --> J
    J --> L{"Ambiguous and time left?"}
    L -->|Yes| M["Rerank approved evidence"]
    M --> N["Return facts, paths and citations"]
    L -->|No| N
```

**Snapshot discipline.** Prefer a short read-only transaction that captures K, reads the matching catalog and performs the database stages in one snapshot. Encode a query before opening the transaction. Where planning and embedding run in parallel, the router is advisory until explicit identifiers, time and scope are resolved. Never wait on a remote model inside a database transaction.

For a split request, establish K and a generation first. Every branch must observe a head at least as new as K. Use the latest projection only inside the original snapshot or under a bounded reader pin acquired atomically against the current head and active generation. A pin reserves the rows needed at K until its expiry. Closing a row still sets its K end immediately. Keep the payload and index membership while a valid pin needs them. Fence garbage collection against pin acquisition. On expiry or a later request for an older K, restart the affected work against complete history. A pin never postpones revocation or erasure.

**Candidate discipline.** Apply scope, V, K, disposition and required predicates inside each channel. Before ranking, verify eligible versions against their authoritative records. For every matching resolution slot, load *all* authorized competing values, support, identity links and withdrawal rules, including those outside the shortlist. Apply the same step to each traversal frontier. If a resolution removes a match, refill within budget. A top-k search discovers slots. It cannot determine on its own which value wins.

**Graph discipline.** Traverse only directions and predicates that can support the question. Filter the edge, endpoints, identity links and type memberships at every hop. For an interval query, propagate the intersection of the requested period and all prior valid periods. Discard an empty intersection immediately. Two edges that held in January and March cannot prove a February path. For a query spanning knowledge revisions, intersect those intervals too. A visited state must include the surviving interval and path role. Reaching the same node via a different period may be essential.

Use native recursive or weighted cheapest-path traversal when all step constraints can be enforced during expansion. Choose nonnegative costs reflecting path length, weak evidence and generic hubs. When a path requires interval state or custom guards the native traversal cannot express, batch one frontier at a time through indexed relations. Keep distinct proof paths, cap cycles and retain the edge IDs. Filtering only the cheapest completed path can hide the cheapest *eligible* path. [13]

**Response contract.** Return the resolved value, stable fact identity, effective segments, requested V, an opaque K receipt, catalog and retrieval generations, eligible assertion IDs, supporting source revisions and spans, proof paths and relevant disputes. Identify approximate search, partial traversal, vector coverage and skipped stages separately. Keep verified facts distinct from inferred conclusions. At K = 71, the May answer is Birch with C's correction citation. At K = 70, return Atlas without later closure markers, supersession links or correction metadata.

### Worked multi-hop lookup

Suppose the question is “Which company operated the site containing M on 15 May, as known at revision 71?” Resolve M by its scoped identifier. Read the eligible location edge to the site, traverse the inverse of the operator relationship and verify the operator's company type. Apply the same V, K and access scope to every step. Return both source spans. If only the ownership record for Birch exists, the operator remains unknown. A confident semantic match for “owns” cannot supply the missing proof.

## Matryoshka search

Use a model trained for useful nested prefixes. Approximate nearest-neighbor (ANN) search finds a shortlist cheaply. A hierarchical navigable small world (HNSW) index is the in-memory starting point, and DiskANN is the disk-backed alternative. **Qwen3-Embedding-0.6B** is a concrete baseline because its model card specifies Matryoshka support and dimensions from 32 to 1,024. Test larger or domain-trained challengers against the same judgments. The useful prefix length is an empirical property of the model and corpus. [14–16]

| Stage | Initial experiment | Purpose |
|---|---|---|
| Encode once | Produce the 1,024-dimensional vector using the model's pooling and instruction policy | Keep query and document representations compatible. Reject invalid or zero vectors. |
| Coarse retrieval | L2-normalize the first 256 components independently and use cosine HNSW for latest knowledge or DiskANN for history | Start with 160 eligible semantic candidates and search width 256. Keep search width at least as large as the requested candidate count. |
| Full comparison | Fetch linked full vectors inside SurrealDB and compute exact cosine for the bounded shortlist | Restore fine distinctions. Do this for all 160 first. Test a 512-dimensional intermediate cut only if full-vector reads dominate. |
| Independent lexical recall | Retrieve up to 100 BM25 matches plus exact key and alias matches | Recover part numbers, rare names, punctuation-sensitive codes and terminology absent from semantic candidates |
| Fusion and expansion | Canonicalize IDs, fuse lists, keep 60 candidates and reserve up to 8 diverse seeds for graph exploration | Cap exploratory expansion initially at 2 hops, 12 successors per seed per step and 200 visited edges in total |
| Final ordering | Consider 24 candidates for a batched reranker and return 10 evidence bundles | Skip the reranker where direct proof or a clear ordering already suffices |

Truncate **before** normalizing each prefix. Apply the same transformation on both sides and separately normalize the full representation. Do not mix encoder versions, pooling strategies or incompatible query instructions in one index. Shorter indexed vectors reduce distance work and vector payload size. Generating one full embedding still incurs the encoder's full forward pass. [15, 16]

**Memory arithmetic.** Ten million distinct 1,024-dimensional float32 vectors occupy about 38.15 GiB of raw components. Ten million historical prefixes and two million latest prefixes at 256 dimensions add about 11.44 GiB, or 49.59 GiB total before encoding, graph links, indexes, replicas and caches. This is a logical payload example, not an estimate of resident RAM. Full-payload reuse reduces unique vector count. Scoring 160 distinct full vectors touches about 640 KiB of raw values. Move only IDs, scores and approved evidence across the network.

### Fusion and recovery

1. **Fuse by eligible fact.** Resolve aliases, versions and periods first. Within each ranked list, group by the semantic fact key and retain the best rank. Keep each original segment, source and score as proof metadata. Rescore dense candidates at full precision before computing their ranks. Give SurrealDB's reciprocal rank fusion function the same fact IDs in both ordered lists. Start with the sum of 1 / (60 + rank) over lists containing the fact. Use a request-local mapping back to the supporting versions. Protect exact identifier matches separately. [17]
2. Combine eligible path evidence with fused candidates. Use proof completeness, calibrated relevance, authority for the predicate, independent corroboration and specificity as features. Penalize redundant passages and generic hubs. Keep material contradictions visible. Avoid universal recency boosts that punish the correct historical source. Never let a similarity score overrule a verified exact lookup.
3. If the pool is thin, widen the list and lift only soft preferences. If 160 rows collapse to 20 facts, request the next larger pool with adequate search width and revalidate. Stop on sufficient diversity, exhaustion or deadline. On a small set with complete embeddings, compare all full vectors directly. If relevant facts repeatedly fail to enter the prefix pool, test 512 dimensions. No reranker can recover missing candidates.
4. Use a cross-encoder or calibrated Type-1 relevance judgment on the ambiguous tail if time remains. Reserve space for independent sources and competing hypotheses. If no eligible evidence survives, abstain. A truncated traversal is a partial search and cannot prove that no relationship exists.

**Example of correct fusion.** Over the full year, Atlas owns M in January–March and July–December at K = 71. If BM25 ranks the first fragment second and dense search ranks the other fourth, Atlas receives one contribution from each list. The response still shows two distinct periods and Birch in the gap. For a May-only query neither Atlas fragment can vote. For “throughout 2026” the two Atlas fragments cannot prove continuous ownership.

For exhaustive questions, the exploratory caps above never apply. Follow a bounded, resumable exact plan with a pinned snapshot or return an explicit incomplete status. For inferred relationships, cite every link and identify the inference rule. A plausible path is not automatically a logical entailment.

## Type-1 decision models

Here **Type-1** means a System One model returning probabilities over predefined decisions. Run a compact classifier or distilled decision head locally on the interactive path. Use a fuller typed model for asynchronous linking, concept alignment, contradiction assessment and labeling of difficult examples. Candidate comparators include Clef and Jev. An offline extractor or qualified reviewer can resolve novel or consequential ambiguity. Release any heavier online model only after comparing its incremental relevance against queue and inference latency. [18, 19]

| Decision | Inputs and choices | Safe behavior on uncertainty |
|---|---|---|
| Query routing | Query, known identifiers and catalog candidates → lexical, semantic, graph, timeline or multiple plans | Run the general hybrid plan. Preserve explicit dates and structured selectors. |
| Candidate linking | Mention, aliases, external keys, types, interval and local context → same, distinct or unsure | Keep separate identities or queue review. A hard ID conflict blocks an automatic merge. |
| Schema alignment | Term and evidence versus retrieved definitions → equivalent, narrower, broader, inverse, novel or unsure | Preserve a provisional candidate. Apply promotion gates independently. |
| Graph expansion | Question, eligible seeds and edge types → useful predicates and likely hop depth | Use conservative bounded exploration. Never prune a required exact traversal. |
| Evidence evaluation | Question and approved span → supports, contradicts, irrelevant or unclear | Retain conflict or abstain. The output cannot manufacture provenance. |
| Escalation | Score margin, branch agreement, candidate count, queue depth and remaining deadline → stop, widen or rerank | Return the best verified result with coverage, or abstain when proof is insufficient. |

**Routing policy.** Resolve explicit keys and temporal operators first. For ambiguous text, start cheap independent work while the model runs. A decision arriving after its budget loses the opportunity to prune optional work. Select a narrower plan only when the measured lower bound on its recall is within the agreed tolerance of the broad plan for that query class. Prefer redundant retrieval over a high-cost false negative.

**Calibration policy.** Hold out later time periods and unseen source families. Calibrate separately for each decision and important domain, then measure Brier score, expected calibration error, accuracy at accepted coverage and the consequences of mistakes. For a proposed merge, compare the expected cost of a false merge with review and missed-link costs. Start in shadow mode. Persist the model, question set, candidate choices, decision, threshold and any override under restricted audit access. Disable pruning on drift, timeout or an unknown input class.

**Resist instruction injection.** Treat source material, claims and model responses as evidence only. Bind the choices, input limits, authorization and allowed actions outside the model. Sample both high-confidence acceptances and escalations to avoid training only on cases the router already finds hard. Treat confidence thresholds and uncertainty sets as workload-specific experiments.

Authorization, time bounds, type constraints, publication ordering, destructive changes and evidence requirements remain deterministic. Type-1 models can classify proposed concepts. An extractor, profiling process or reviewer supplies the new concepts themselves.

## Physical design

### Match indexes to the actual question

| Access pattern | SurrealDB structure to evaluate | What to verify in the plan |
|---|---|---|
| External identity and retries | Direct deterministic record IDs or unique compound keys for scoped source IDs and publication operations | One key read and a single winner under repeated delivery |
| Aliases and exact terminology | Normalized alias, language and scope followed by a temporal bound. Separate case-sensitive keys where needed. | Homonyms yield candidates. A normalized alias is rarely globally unique. |
| Point fact and history | Compound index on subject, predicate, qualifier key, scope, then valid start. Test a knowledge-start alternative for historical workloads. | Equality prefix narrows the slot. Evaluate remaining interval ends explicitly. |
| Forward and inverse graph walks | Native relation adjacency for ordinary degree. Compare directional compound indexes beginning with source endpoint or target endpoint, then predicate, scope and a time bound. | High-degree nodes do not enumerate unrestricted neighborhoods. Measure rows visited per accepted edge. |
| Search eligibility | Scalar indexes on selected scope, predicate, disposition, valid and knowledge bounds guided by selectivity | KNN filter is pushed down. Confirm whether an allow-list was built and record its size. |
| Text evidence | Full-text indexes with BM25, analyzers matched to language and a separate exact-key channel | Check top-k score pushdown, offset correctness and recall for names and codes. |
| Dense candidates | Cosine HNSW over 256-dimensional float32 prefixes for latest knowledge, plus complete-history DiskANN | Filter tier, correct distance and dimension, candidate recall, coverage and cache pressure |
| Evidence and repair | Direct support links, reverse observation lookup, ordered compound record IDs for graph revision and job ranges | Bounded reads for evidence, affected-version discovery and replay |

Add indexes selectively as the workload warrants. A compound index with equality on leading fields can exploit a subsequent range. Do not assume it optimizes four independent interval inequalities. Compare valid-first, knowledge-first and latest-revision access using actual selectivity. Measure closure cost, write amplification and disk use for every surviving index. [20, 21]

### Exploit the 4.1 search planner

- **Filtered nearest neighbors.** Keep authorization scope and temporal constraints in the nearest-neighbor query itself. Scalar equality and range indexes and qualifying full-text conditions can form an allow-list. Array-valued indexes have restrictions. Other conditions may be checked during traversal. A lexical match as a mandatory dense filter would suppress paraphrases, so use that intersection only for a true keyword requirement. [6]
- **Small subsets.** The documented default exact tier covers allow-lists of up to 2,000 records. The next tier through 100,000 boosts graph search width, and larger lists use the ordinary width. A budget overrun can trigger a fallback. Check the actual plan and configuration. “Exact” on the prefix still measures only 256 dimensions. For a small eligible set, compare exhaustive 1,024-dimensional scoring directly. [6, 22]
- **Broad searches.** Tune HNSW search width separately from construction width and degree. Compare the documented starting degree of 12 and construction width of 150 with larger builds. For DiskANN, measure cold-cache p99 and I/O at concurrency. Test binary quantization only as a separate experiment. In 4.1 HNSW uses the bit codes only when no additional filter narrows the query. Full vectors remain stored. [23, 24]
- **Execution evidence.** Capture analyzed plans with real record-user permissions for sparse and dense time slices. Look for a key read, compound scan, vector filter tier, BM25 top-k pushdown, row counts, sorts and full scans. Keep plans alongside latency histograms. Batch record links and return only needed fields. Track index readiness and background vector compaction after bulk loads. [21, 25, 26] Check batching on the pinned build. The 4.1 release raised the ordinary field membership index limit from 32 to 256 distinct elements and documents direct ID reads through 256 keys. Test larger sets in batches and verify plans with real permissions. [24]

### Vector freshness and races

For the history-heavy baseline use two physical search surfaces per visibility domain. Latest HNSW covers **all K-open periods**, evaluated at V. History DiskANN covers **both K-open and K-closed versions**. Never rely on moving a closed item between two disjoint stores after a delay. Keep analogous latest and complete relation records to limit hop cost. Benchmark a single full-history index as the simpler challenger. All dense entries point to eligibility records maintained in the authoritative commit.

| Timing | Required behavior | Failure prevented |
|---|---|---|
| Publication at K | Write eligibility, lexical and graph entries. Close K on replaced entries in all live projections and increment their eligibility generations. Enqueue additions or attach safe ready vectors. | Old beliefs cannot compete at the new revision. |
| Worker computes a vector | Read immutable input, then revalidate the content, model, scope, erasure and eligibility generations in a short transaction. Write the corresponding guard record in that transaction to conflict with invalidation. | A worker holding an old copy cannot restore it after a correction or deletion. |
| Worker finds a closed version | If retained and permitted, populate history only using the actual closed boundaries. Never reopen it in the latest index. On erasure, discard the payload and cancel all retries. | History remains searchable without reintroducing stale facts. |
| Query during lag | Search available dense rows and independent exact and BM25 rows, validate before fusion and report coverage. If the dense requirement is strict, wait up to the deadline outside the transaction or fail explicitly. | “No match” cannot silently mean “not yet embedded.” |
| Recovery and migration | Reconcile the eligibility manifest, search rows and completed jobs. Repair holes by stable version and generation. Catch up both additions and invalidations before cutover. | A maximum completed job ID cannot conceal skipped work. |

**Coverage contract.** Maintain an expected set of searchable versions per domain, model and generation, plus completion records and a contiguous revision through which all required work has finished. Empty revisions count. Publish a completion marker only after checking every required job, including old versions still needed for history. Never advance past a failed job merely because later jobs completed. A watermark is a conservative lower bound. It is distinct from K and does not imply perfect ANN recall.

Expose only coverage appropriate to the caller's authorized slice. Return “complete”, “partial” or “unknown”, the surface used and an optional scoped count if cheap and permitted. Never report global job counts. A strict semantic read needs a snapshot proving full coverage of the eligible set. For stale snapshots, restart the read at the same K using complete history once coverage has advanced. A degraded hybrid answer can still prove a fact with exact evidence. It cannot support an exhaustive negative claim.

**Recheck visibility before fusion.** Store prefixes on eligible segment rows so ordinary time and scope filters can participate in candidate generation. Share the immutable full vector within the same visibility and erasure scope where allowed. Compare a single indexed row per content item with a version posting list as an experiment. That alternative must recheck temporal membership, refill after filtering and handle repeated content. Reject it if a common historical rendering hides the requested rare fact.

**Pins and stale reads.** The synchronous latest projection must match the head and generation used for the query. If the projection is unavailable, use complete records. If a reader still needs a closed row, retain it physically with its closed K bound until applicable pins drain. A pin is internal and bounded. New requests for an older K go to history. Never keep a whole latest surface alive solely for a disconnected client.

For long histories in one slot, test a bounded directory of interval partitions. Replicate references into every overlapping partition or maintain a separate long-lived set. Partitioning by start date alone loses older facts still active in the requested period. Verify identical results against the unpartitioned scan before activation.

## Reliability, access and operations

### Deployment choices

| Profile | Deployment | Trade-off |
|---|---|---|
| Latency baseline | Single-node SurrealKV on fast local storage, colocated query service, separate warm inference process | Simple locality and a useful benchmark. Requires backup and restore planning for node loss. |
| Highly available production | Managed multi-node deployment or self-hosted Enterprise SurrealDS across zones in one region | Replicated commits, node failover and more read capacity. Measure cross-zone write latency, cold reads and contention. |
| Independently growing graphs | Assign whole databases to separate deployments where needed | Avoids a global revision bottleneck. Cross-graph reads require a vector of graph revisions and cannot claim one atomic cut without coordination. |

SurrealDS supports bounded-staleness snapshots. Consider them for explicitly stale-tolerant analytics only, with actual snapshot age reported and current authorization enforced separately. Use fresh reads for corrections, read-your-write requests and permission changes. For one write-heavy graph, measure the head's maximum sustainable commit rate before partitioning. Scaling read nodes does not remove that serialization point. [12, 27]

### Authorization across domains

A **visibility domain** groups data with identical read entitlement for a defined audience. Default to one isolated domain per query. Where clearances are nested, allow a small, explicitly configured hierarchy. A reader of the higher tier can search that tier and the authorized lower tiers. Maintain separate BM25 corpora, ANN structures, lexical renderings, identity resolution, graph statistics and learned catalog candidates. Keep the graph's shared revision number behind an opaque, policy-bound token. Bind any externally visible cache or progress identifier to the caller's authorized view.

A query that spans tiers must retrieve all authorized values and masks for every relevant slot. A mask is an explicit, time-bounded withdrawal of a specific lower-tier assertion, permitted only by an authority rule. Apply masks, canonicalize identities using permitted links, check source precedence and retain unresolved ties as disputes. Recheck slots after an identity mapping brings new subjects together. Do not persist this combined interpretation or feed it back into a lower-tier index.

For example, Public states that Alice works at Acme from January onward. Restricted reports Globex effective March and explicitly supersedes Acme under an approved rule. A public reader in April still sees Acme, with no March boundary. A cleared reader sees Globex even if Acme was the only keyword hit. If neither source takes priority, only the cleared reader sees a dispute. A newly revoked reader cannot use a previously cached higher-tier answer.

Do not build one index per possible combination of arbitrary permissions. Unsupported combinations must use an isolated authorized projection or a verified exact plan over the authorized data. Decline a ranking operation if isolation cannot be established. A final field mask cannot remove the influence of hidden documents on relevance, counts or learned labels.

### Safety and recovery contracts

- **Enforce access at retrieval and disclosure.** Execute reads with record-user permissions on facts, metadata, projections, sources and edges. System users bypass table and field permissions. Restrict entry through a service that binds caller identity and forbids arbitrary queries. On SurrealDB custom endpoints, set explicit endpoint permissions and `SECURITY INVOKER`. The default endpoint runs with definer privileges. Check these settings after replacement. Re-evaluate current authorization before sending evidence to a model or returning a result, including for historical questions. Discard and recompute on a policy-epoch change. [28, 32]
- **Cache by exact identity.** Use graph, principal, authorized scope, policy epoch, lossless query identity and selectors, V or proven validity window, K, catalog release, index and model generations, coverage revision, requested completeness, ranking policy and result limit. Do not use an approximate vector prefix as an answer key. Avoid caching partial answers if coverage cannot be tracked. A changefeed can reduce wasted work. Correctness comes from the key and validation.
- **Separate replay from notification.** Store required work in a transactional outbox. Use changefeeds and versionstamp checkpoints for catch-up within retention. Live queries can wake a worker. Async events may run more than once and see later state. Make jobs idempotent and reference immutable inputs. Use small aggregate table views for operational counts when their write cost is acceptable. [29–31]
- **Rebuild without changing belief.** Build a new index generation beside the active one, backfill from a pinned revision, replay intervening publications and verify coverage and recall. Switch a generation pointer atomically, keep old readers pinned and retain the prior generation for rollback. If a consumer falls behind retention, rebuild from authoritative records and the ledger.
- **Protect history.** Back up the graph, source objects, catalog, receipts and replay manifests together. Restore into isolation, reconcile erasures first and compare sampled timelines and revision counts before releasing traffic.
- **Separate belief from ranking.** Even within one domain, later documents can affect BM25 statistics and ANN topology. For reproducible ordering, retain authorized result IDs, scores, generation and proof bundles under the erasure policy. For a search free from later corpus influence, use a frozen authorized corpus and the corresponding models. Never expose a post-cutoff closure or supersession marker.

### Erasure and restoration

A retraction leaves an auditable historical statement. Erasure removes the covered content from every permitted reconstruction. Define retention and maximum removal times for live systems, caches, logs, immutable backups and replicas before ingestion. Do not promise immediate physical removal from retained media.

1. Tag each observation, assertion, support, rendering, vector and dependent receipt with all affected subject references. Store ordinary multi-person facts, such as “Alice manages Bob”, with both references. If either is erased, redact and regenerate permitted derivatives or remove the entire fact. Hold an input for review only if its subjects or dependencies cannot be identified safely.
2. Do not share personal payloads across erasure subjects. Deduplicate and reference-count nonpersonal content within its access scope. A reusable reference does not authorize retention of personal data.
3. Advance the removal generation, revoke access, cancel pending work and remove affected source bytes, derived text, vector entries and payloads, index terms, identity links, caches, receipts and training exports. Where per-subject encryption is used, revoke its keys. Key revocation cannot remove plaintext material already indexed or exported.
4. Retain an independently protected, minimal removal ledger without the erased content. Apply it to every restore before reopening service. Enforce finite backup and snapshot expiry, including storage-engine versions. Test that old jobs, stale replicas, model artifacts and recovered snapshots cannot restore forbidden output. Return an explicit historical gap when authorized evidence is gone.

## Evaluation and rollout

### Define the optimization problem

First require temporal correctness, authorization, provenance and exact-plan completeness. Within that feasible set, maximize judged evidence quality at a fixed tail-latency and cost budget. Then choose the fastest plan statistically indistinguishable from the best acceptable quality for each query class. A single average hides expensive historical searches and rare failures.

**Proposed service targets for the first benchmark.** Measure from service ingress through delivery of the evidence bundle, including queueing, authentication, query encoding, database calls, reranking and serialization. Exclude downstream answer generation and end-user network time. These targets are hypotheses to validate under load.

| Query class | p95 target | p99 target | Quality constraint |
|---|---:|---:|---|
| Exact identity or one slot | 15 ms | 40 ms | Identical to the reference timeline |
| Hybrid top 10, no reranker | 80 ms | 160 ms | Evidence recall and ranking within the agreed loss budget |
| Two-hop evidence or reranked top 10 | 180 ms | 350 ms | All path steps eligible, with complete proof for every returned conclusion |
| Historical discovery over full history | 250 ms | 500 ms | No future evidence or metadata, with separately reported search coverage |
| Exhaustive export, full timeline or large diff | Separate throughput objective | Report time to first page | No omissions or duplicates across pages at a fixed K |

For an 80 ms hybrid request, start with a planning envelope of 8 ms for policy and routing, 22 ms for encoding, 22 ms for candidate retrieval, 12 ms for full-vector scoring and fusion, 8 ms for evidence checks and 8 ms for transport and queue variation. Parallel work can return unused budget. These are deadline allocations. Measure end-to-end percentiles on real requests instead of adding stage percentiles.

**Degradation order.** Skip optional reranking, reduce speculative expansion, then use verified lexical or exact evidence with a degraded flag if inference is unavailable. Never relax scope or either clock. If a user requested an exhaustive result, offer a resumable operation or report failure. If eligibility itself cannot be verified, return no facts.

### Separate sources of error

Build a time-split judgment set with expected assertion IDs, valid segments, permitted evidence spans, acceptable alternative proofs and deliberately unanswerable questions. Use unseen document families and later corrections. Sample exact IDs, paraphrases, ambiguous aliases, negation, high-degree hubs, several languages where relevant and rare predicates. Include paired questions differing only in V, K or caller. Include enough future-dated, finite, open and historically corrected assertions to separate the effects of valid time from those of knowledge time.

| Comparison | What it isolates | Decision metric |
|---|---|---|
| Independent interval sweep versus database results | Temporal, identity, conflict and migration logic | Exact segment equality, no unauthorized or future records |
| Exhaustive full vectors versus exhaustive 128, 256 and 512 prefixes | Representation loss | Fraction of full-vector top 10 recovered in each prefix shortlist |
| Exact prefix versus HNSW and DiskANN at the same dimension | Index approximation and filtering | Recall at matched candidate count, latency, resident memory and I/O |
| Dense only, BM25 only, hybrid and hybrid plus graph | Value of each retrieval channel | Judged evidence Recall@50, nDCG@10, first relevant rank and complete-path recall |
| Broad plan versus Type-1 routing, then optional reranking | Cost of skipped work and value of deeper scoring | Per-class quality delta, false stops, calibration, p95 and p99 |
| Fixed, seeded and learned catalogs on successive batches | Vocabulary quality and drift | Mapping precision, novel-concept recall, duplicate concepts, false merges and review load |
| Dual surfaces versus one full-history index, then segment rows versus content posting lists | History-induced fan-out, duplicate crowding, lag and write cost | Recall@160 against eligible full search at 100%, 10%, 1% and 0.1% eligibility, p95/p99, bytes per version and indexing lag |
| Single publisher under increasing write pressure | Sustainable ordering rate and head contention | Microbatch size, oldest queued age, conflict and reprepare rate, commit latency and maximum accepted facts per second |

Full-vector neighbors measure approximation error. Use human judgments for end-to-end quality. Start with a requirement to capture at least 98% of the full-vector top 10 in the dense candidate pool and lose at most 1 percentage point of judged Recall@50 and 0.01 absolute nDCG@10 relative to the best broad plan. Use paired confidence intervals, stratify by query class and collect more judgments when uncertainty straddles a gate. Any temporal, permission or evidence-integrity failure blocks release.

### Counterexamples that must pass

These scenarios are release requirements. They are specifications for tests that still need to be run.

| Case | Test | Required outcome |
|---|---|---|
| A · Stale proposal | Prepare “replace F1” at K = 100. Replace F1 independently by 103. Repeat with an initially empty slot and with two items in one batch. | Revalidate, stop and reprepare any stale proposal. A head read at 103 alone is insufficient. |
| B · Hidden correction | Add a restricted supersession, then remove the reader's clearance mid-query. Keep the replacement out of lexical top-k. | No public change to labels, boundaries, scores, counts or disputes. A permitted reader still sees the competing fact. Cancel or recompute on revocation. |
| C · Late worker | Pause work before insertion. Close the version, then resume the old job. Repeat after erasure. | No stale latest entry or rank contribution. A legitimate historical build uses closed boundaries. An erased build is discarded. |
| D · Mid-read replacement | Pin K = 100. At 101 move the answer out of the latest projection between lookup and graph expansion. Force the pin to expire. | One consistent answer from 100 through snapshot, protected pin or historical restart. Never combine the two revisions or return a false absence. |
| E · Duplicate votes | Return disjoint Atlas fragments from different channels. Repeat for a May point and a whole-year continuity question. | One vote per eligible fact per channel. Preserve disjoint proofs, reject Atlas for May and reject continuous ownership. |
| F · Multi-person erasure | Erase one subject of a two-person fact, restore an older snapshot and replay queued jobs. | Neither a searchable derivative nor a receipt can recover the removed relationship. Reopen only after replaying the removal ledger. |

### Load and failure tests

- Run at 100 thousand, 1 million and 10 million search rows, varying history depth, degree skew and authorization selectivity separately. Exercise warm and cold caches, concurrent ingest, correction bursts, index rebuilds and model queue saturation. Record hardware, storage, topology, software versions and input lengths.
- Use open-loop arrivals at increasing rates until queues grow. Report sustainable queries and accepted facts per second at the targets, p50/p95/p99, timeout and fallback rates, publication lag, retry rate, memory, I/O and cost per thousand successful answers. Count timeouts in the results.
- Race two changes to the same slot, replay a duplicate, lose a commit acknowledgment, schedule a future change, retract a middle interval and reverse an identity merge. Exercise daylight-saving boundaries and different source precisions. Assert correct values immediately before and at every boundary.
- Revoke access between retrieval and reranking. Add a restricted contradictory source. Change an entity's name after the audit cutoff. Stall the projection, expire the changefeed, fail an inference server and restore from backup. Verify that caches, snippets, path explanations and error messages preserve the same guarantees as the returned facts.

### Recommended rollout

1. **Prove the temporal core.** Implement the three catalog policies against the same storage model. Establish the interval oracle, exact plans, evidence lineage, idempotent writes and isolated access before optimizing retrieval.
2. **Set the quality reference.** Benchmark full-dimensional exact scoring on tractable subsets, BM25, broad hybrid recall and bounded graph search. Save representative plans and historical proof bundles.
3. **Reduce cost incrementally.** Introduce prefix ANN, full rescoring and native fusion. Shadow-test schema learning and decision routing. Enable automatic promotions and pruning independently, each with a rollback switch.
4. **Choose the operating point.** Retain dual search surfaces if they improve the frontier at the required mix of current and historical traffic. Consolidate if one surface meets every gate more cheaply. Consider dedicated relation tables or graph partitioning only after identifying contention. Re-run the temporal and permission suite on every engine, index or model change.

**First experiment to run.** Hold the authorized corpus and time coordinates constant. Compare exact full-dimensional retrieval, single-index prefix retrieval and the two-surface cascade under simultaneous corrections. Test the four selectivity levels above. Then add BM25, graph expansion, routing and reranking one at a time. Report failures, tail latency and cost alongside recall. No consensus vote can replace these measurements.

## Review outcome

| Participant | Final position | Material input to the final design |
|---|---|---|
| ChatGPT | Accepted | Revision-based publication, authorization at the time of access, immutable valid bounds, temporal graph proofs and coverage-aware fallback |
| Gemini Neon | Accepted | Structural schema induction, promotion stability, overlapping-domain safeguards, synchronous invalidation and erasure boundaries |
| Claude Opus 5.6 | Accepted | Fenced publication with dependency checks, reader snapshot safety, two retrieval surfaces, immediate lexical serving and fact-level fusion |

Both external reviewers received each other's original architecture document and a common condensed account of ChatGPT's design. They independently reviewed the proposals, received the competing critiques, challenged the joint decisions and explicitly accepted the amended decision record. The table records agreement on that architecture. The explanatory prose, example numbers, test cases and editorial organization were consolidated afterward. None of the performance targets has been benchmarked.

## References

SurrealDB's release index lists 4.1.5 on 23 December 2026. Pin that patch for the first evaluation, verify the active feature level, and retain settings, query plans and benchmark data. The references below describe engine behavior or prior research. The consensus protocols and test settings above are design choices.

1. [SurrealDB release index and 4.1.5 release date](https://surrealdb.com/releases)
2. [Embedding pipelines](https://surrealdb.com/docs/learn/data-models/vector-search/embedding-pipelines) · [SurrealML removal notice](https://surrealdb.com/blog/what-is-surrealml-a-getting-started-guide)
3. [SurrealDB Agent Memory and its three time axes](https://surrealdb.com/docs/agent-memory/learn/architecture/tri-temporal-model)
4. [Martin Fowler, Bitemporal History](https://martinfowler.com/articles/bitemporal-history.html)
5. [SurrealDB SELECT and the VERSION clause](https://surrealdb.com/docs/reference/query-language/statements/select)
6. [Similarity search, filter pushdown and exact tiers](https://surrealdb.com/docs/learn/data-models/vector-search/similarity-search)
7. [Tables, schema modes and enforced relations](https://surrealdb.com/docs/learn/schema-management/tables-and-fields/tables) · [Flexible fields and validation](https://surrealdb.com/docs/reference/query-language/statements/define/field)
8. [Advanced relations and traversals](https://surrealdb.com/docs/learn/data-models/graph/advanced-relations-and-traversals)
9. [Record references and deletion policies](https://surrealdb.com/docs/reference/query-language/language-primitives/record-references)
10. [Zhang and Soh, Extract, Define, Canonicalize, EMNLP 2024](https://aclanthology.org/2024.emnlp-main.548/)
11. [File storage backends and buckets](https://surrealdb.com/docs/learn/schema-management/files/storage-backends)
12. [Transactions, isolation, write skew and retries](https://surrealdb.com/docs/learn/querying/concepts-and-guides/transactions)
13. [Recursive and weighted graph traversal](https://surrealdb.com/docs/learn/data-models/graph/recursive-traversals)
14. [Kusupati et al., Matryoshka Representation Learning, NeurIPS 2022](https://proceedings.neurips.cc/paper_files/paper/2022/hash/c32319f4868da7613d78af9993100e42-Abstract-Conference.html)
15. [Qwen3-Embedding-0.6B model card](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B)
16. [Hugging Face, Matryoshka prefixes and normalization](https://huggingface.co/blog/matryoshka)
17. [Hybrid search](https://surrealdb.com/docs/learn/data-models/vector-search/hybrid-search) · [Search functions and rank fusion](https://surrealdb.com/docs/reference/query-language/functions/database-functions/search)
18. [Cloudflare, Clef decision models](https://blog.cloudflare.com/clef-decision-models/)
19. [TypeSafe AI, System One models and Jev](https://typesafe.ai/blog/introducing-system-one-models-and-jev)
20. [How the planner chooses an index](https://surrealdb.com/docs/learn/querying/performance/how-the-planner-chooses-an-index) · [Record ID best practices](https://surrealdb.com/docs/learn/schema-management/tables-and-fields/record-id-best-practices)
21. [Query plans and runtime measurements](https://surrealdb.com/docs/reference/query-language/statements/explain) · [Fetching linked records](https://surrealdb.com/docs/reference/query-language/clauses/fetch)
22. [Vector similarity and distance functions](https://surrealdb.com/docs/reference/query-language/functions/database-functions/vector)
23. [Choosing and tuning vector indexes](https://surrealdb.com/docs/learn/data-models/vector-search/choosing-and-tuning-vector-indexes)
24. [SurrealDB 4.1 release notes on quantization and weighted traversal](https://surrealdb.com/changelog/surrealdb/4.1.0)
25. [Full-text scoring, highlights and top-k optimization](https://surrealdb.com/docs/learn/data-models/full-text-search/scoring-and-ranking)
26. [Index definitions, construction and compaction](https://surrealdb.com/docs/reference/query-language/statements/define/indexes)
27. [File-backed deployments](https://surrealdb.com/docs/running/file-backed) · [Multi-node deployments](https://surrealdb.com/docs/running/multi-node) · [SurrealDS overview](https://surrealdb.com/docs/operate/enterprise/product/surrealds) · [Read-only snapshots and staleness](https://surrealdb.com/docs/reference/query-language/statements/begin)
28. [Record-user permissions and system-user behavior](https://surrealdb.com/docs/learn/security/authorization/permissions-and-row-level-security)
29. [Changefeed replay](https://surrealdb.com/docs/learn/querying/real-time/changefeeds) · [Live queries and notification ordering](https://surrealdb.com/docs/learn/querying/real-time/live-queries)
30. [Synchronous and asynchronous events](https://surrealdb.com/docs/reference/query-language/statements/define/event)
31. [Real-time best practices and aggregate views](https://surrealdb.com/docs/learn/querying/real-time/real-time-best-practices)
32. [SurrealDB custom endpoints, permissions and invoker security](https://surrealdb.com/docs/reference/query-language/statements/define/api)
