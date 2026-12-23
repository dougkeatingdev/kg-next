# Retrieval and governance

The examples use JSON request bodies. Start with [the local service and bearer token](../README.md#first-publication). Use the same scope grant for a question and its follow-up. The examples assume the named predicates and facts exist in that grant.

## Change the search index

Use the administrator route `POST /v1/index/migrate`. It affects the entire graph. Plan for enough disk space to keep both generations and their history. The existing model and width must remain configured while the replacement is being built.

For a width-only change, set just `KG_NEXT_INDEX_DIMENSIONS`. For a model change, set `OPENROUTER_NEXT_EMBEDDING_MODEL`, `KG_NEXT_DIMENSIONS` and the desired `KG_NEXT_INDEX_DIMENSIONS` in the server environment and restart. The indexed width must fit the full vector. The request body cannot override server settings or expand `KG_EMBED_SCOPES`.

| Request | Effect |
| --- | --- |
| `{"action":"status"}` | Shows the checkpoint, head, target, coverage and readiness. Verification scans assertion history and projection rows. |
| `{"action":"start"}` | Pins the current knowledge revision as `base`. Repeating this with a matching target resumes the same build. |
| `{"action":"step","limit":16}` | Seeds historical and current projections, replays later additions and closures, then processes up to 16 eligible vector jobs. Repeat until `ready`. |
| `{"action":"activate"}` | Rechecks coverage and switches the persisted generation pointer in one fenced transaction. In-flight reads keep their pinned search services. |
| `{"action":"abort"}` | Abandons a build before activation. The serving generation stays active. |

The step limit ranges from 1 to 128 and defaults to 16. It bounds vector work only. Seeding scans in pages of 128 and checkpoints complete revision intervals. A width-only rebuild can reuse matching full vectors. Other missing vectors may require **paid embedding requests**, including historical evidence. Each provider batch belongs to one permitted scope. Excluded scopes retain lexical coverage.

If a write races the checkpoint or cutover, check status and repeat the step against the new head. `through` starts at −1. Activation requires `through == head`, consistent lexical and dense projections and complete eligible embeddings with usable prefixes. Inspect the target width and provider configuration if progress stalls. A failed vector job backs off before retry. Removal applies across generations.

After activation, move the active model and dimensions to the ordinary settings and clear the next settings. Restart can match the active generation against either configuration. Retired and abandoned tables remain on disk. To return to a prior model, build it from current history using the same procedure. A retired generation stops receiving new writes.

## Expand search results

Send this to `POST /v1/query` for offline lexical seeds. Choose `semantic: "auto"` for hybrid retrieval when embeddings are configured.

```json
{"query":"Atlas","semantic":"off","at":"2026-05-15","expand":{"seeds":3,"hops":2,"fanout":6,"allow":["owner","employer"]}}
```

Use free text without `subject`, `predicate` or `throughout`. The direct hits remain in `hits`. Each `expansion.paths` entry carries the seed evidence and additional edges over their common valid interval. The seed itself does not count against the one or two added hops. Seeds default to three and fanout to six, with maxima of eight and sixteen. An optional `allow` or `deny` list limits the additional predicates. A denial excludes the corresponding inverse as well.

`POST /v1/ask` accepts the same `expand` object on text discovery, for example `{"question":"Find Atlas","expand":{"hops":1}}`. Alternate searches share a budget of 200 edge visits. Direct exact matches retain priority. Disputed edges cannot establish a connection. Check `expansion.partial` on queries and the answer status on questions before drawing conclusions.

For a shortest connection, send both endpoints to `POST /v1/paths` and omit `steps`.

```json
{"start":"M","end":"Birch","at":"2026-05-15","direction":"both","maxHops":4,"deny":["competitor"]}
```

The bidirectional search defaults to both directions and four hops. Use `out` or `in` for directed paths and a maximum of one through eight hops. Ordered `steps` remain a separate mode. Paths use reconciled facts, identity redirects and intersecting time intervals at one knowledge revision. An incomplete search may return `partial: true` without a path. This does not prove disconnection.

## Analytical questions

Examples for `POST /v1/ask` include “How many members does M have?”, “When did the owner of M change?”, “Compare the owner of M on 2026-03-01 and 2026-04-01” and “How are M and Birch connected?”. Dates use UTC. “Last week” means the previous Monday through the following Monday, exclusive. “Yesterday”, “last month”, “last year” and “between 2026-03-01 and 2026-04-01” also resolve locally. Intervals exclude the end.

For a client that already knows the selectors, send an explicit request.

```json
{"question":"Compare ownership","analytics":{"kind":"compare","entity":"M","predicate":"owner","dates":["2026-03-01","2026-04-01"]}}
```

Use `"count"` or `"timeline"` without `dates`, optionally with a top-level valid interval. A comparison reads only the two selected UTC days. A timeline defaults to the broad historical interval. An unconstrained “When did Atlas own M?” uses the canonical owner ID. Counts cover distinct positive facts in the authorized view. A complete empty result can yield zero. Missing or disputed evidence cannot establish a change. Partial results omit the count, including when citations exceed the response limit (default six, maximum twelve).

For a follow-up, supply only the grounded fields to carry forward.

```json
{"question":"What about on 2026-04-01?","context":{"entity":"M","predicate":"owner","at":"2026-03-01"}}
```

The new date takes precedence. The server retains no conversation. A reader can supply a top-level `snapshot` from the previous response to keep the same knowledge revision. Context cannot select a grant, a model or a revision.

## Decision gates

Both gates are off by default. The [previous model evaluation](../benchmarks/Model-Evaluation-Results.md) has only 15 positive and 13 negative sufficiency cases and eight retirement cases in the frozen confirmation. Those samples are too small to activate these gates. The runner does not install a calibration.

For an independently validated deployment, set `OPENROUTER_DECISION_MODEL`, the API key, approved `KG_ASK_SCOPES` and `KG_DECISION_CALIBRATION_FILE`. Use a trusted local JSON file with this structure.

| Field | Required value |
| --- | --- |
| `model` | Exact configured decision model ID |
| `tasks` | One or two records with different task names |
| `tasks[].task` | `sufficient` or `deprecate` |
| `tasks[].dataset` | Identifier of the held-out labeled dataset |
| `tasks[].threshold` | Fixed probability strictly between zero and one |
| `tasks[].samples` | Rows such as `{"id":"case-37","label":false,"probability":0.02}`, unique IDs within a task |

The server checks the artifact at startup. Each task requires at least 20 positives and 20 negatives, precision ≥ 95%, recall ≥ 80%, false-positive rate ≤ 5% and Brier score ≤ 0.15. These are local acceptance criteria. The operator must verify the labels, model provenance and independence of the holdout. Reserve a separate sample to choose thresholds.

* For `POST /v1/ask`, set `"decision":"gate"` to abstain on weak non-exact search evidence. A failed or unusable decision also returns `insufficient`. Exact hits, deterministic lookups, analytical answers and conflicts retain graph authority. Use `"shadow"` to observe probability without applying a threshold.
* For `POST /v1/documents/stage` or `/v1/documents/ingest`, add `deprecate` with one to eight distinct assertion UUIDs from prior proofs. Enable the scope in both `KG_DOCUMENT_SCOPES` and `KG_ASK_SCOPES`. Use an input passage of at most 4,000 UTF-16 code units. The service checks positive, current, undisputed evidence in the same scope at the document's `validFrom` or the current time, then sends each prior fact and the passage to the decision provider. A score at or above threshold, or a failed decision, flags the draft for named review. Inspect `deprecation` on the draft. Use its original base to commit. Restage with a new operation after a revision change. Only an explicit publication can withdraw an assertion.

## Catalog constraints

Include the following fields in the catalog supplied to `POST /v1/catalog`. This example declares a new relationship.

```json
{
  "mode": "seeded",
  "types": [
    {"id":"Person"},
    {"id":"Employee","subTypeOf":["Person"]},
    {"id":"Company"}
  ],
  "predicates": [{
    "id":"employer","kind":"entity","cardinality":"one",
    "domain":"Person","range":"Company","inverse":"employs",
    "qualifiers":[{"id":"verified","kind":"boolean","required":true}]
  }]
}
```

Publish the entity type memberships first using [the identity workflow](Identity-Ingestion.md#publish-and-resolve-identities). A subtype satisfies a parent constraint. Type evidence must cover the full valid period in the same scope when publishing the fact. Missing types reject the publication. Cycles, unknown parents and vocabulary collisions are invalid. Existing types keep their parent sets and existing predicates keep their semantics. Choose a new ID to change those constraints.

The inverse is a virtual name. A claim that Acme employs Jane becomes Jane's employer relation to Acme, retaining the original observation. Inverse queries and paths use the same canonical proof. Schema view includes inherited memberships. Declared qualifier lists restrict the allowed keys. Values remain wire strings such as `"true"`, `"2.5"` or `"2026-05-15"`. Bad values are quarantined. Omitting the list preserves legacy handling.

## Review aliases and splits

1. As an administrator, call `POST /v1/schema/discover` in one scope. Inspect the evidence and `clusters` pair scores. Neighborhoods compare subjects and objects separately using Jaccard similarity. `neighborhoodGroups` connects terms scoring at least 0.5. These are advisory. Check partial indicators because the comparison uses up to 128 terms and reports up to 100 pairs.
2. For a global mapping, review the **public** provisional observations. Call `POST /v1/schema/crosswalk` with the current revision as the numeric `snapshot`. Here `worksAt` is unresolved and `employer` is already approved.

```json
{"action":"preview","scope":"public","snapshot":42,"plan":{"predicate":"worksAt","rules":[{"target":"employer"}]}}
```

3. Inspect the returned target totals and fingerprint. A single unconditional rule creates an alias. For a split, replace the plan with disjoint rules for at least two approved targets. Every original in the cohort must match a compatible target. For instance, use the following plan with two numeric predicates whose declared units agree.

```json
{"predicate":"measurement","rules":[{"unit":"kg","target":"mass"},{"unit":"m","target":"height"}]}
```

4. Apply the same plan with the reviewed fingerprint, a named reviewer, a new operation and the exact next cursor. Replace the example placeholders with the actual review details.

```json
{
  "action":"apply","scope":"public","snapshot":42,"base":42,
  "plan":{"predicate":"worksAt","rules":[{"target":"employer"}]},
  "reviewed":true,"reviewer":"catalog-owner","operation":"worksAt-42-0",
  "fingerprint":"<64 hex characters from preview>","cursor":0
}
```

Each apply atomically advances the catalog, audit and up to 250 observations. Use the returned `crosswalk.cursor`, a fresh `operation` and the current `base` for each subsequent page until `crosswalk.done`. Keep the original `snapshot`, plan and fingerprint. Resend the identical operation after a lost acknowledgment. Repeating the original preview recovers progress after restart.

The first batch establishes the mapping for new publications in all scopes. Historical replay is public only and each completed batch is visible at its own knowledge revision. Preserve `catalog.crosswalks` on future catalog releases. Use canonical targets for split queries. Unmatched future split values are quarantined. Discovery and replay have a 10,000-proposal bound. Corrections require individual review. Changed cohorts, stale cursors and conflicting subsequent withdrawals halt replay. Earlier batches remain committed.
