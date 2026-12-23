# kg-next

A local bitemporal knowledge graph with a Bun HTTP service, embedded SurrealDB 4.1.5, and optional Mastra extraction and OpenRouter embeddings. Its answers are facts, effective periods, disputes, evidence spans and directed paths. The [consensus design](SurrealDB-Consensus-Architecture.md) describes the wider system.

## Run it

Use [Bun](https://bun.sh/) with platform-specific optional dependencies enabled. The project has been tested with Bun 1.3.13 on Windows x64. You can explore the sample graph without an API key or a separate database.

```powershell
git clone https://github.com/dougkeatingdev/kg-next.git
Set-Location kg-next
bun install --frozen-lockfile
bun start
```

Open [the explorer](http://127.0.0.1:8787/). For optional provider settings, copy [.env.example](.env.example) to `.env` and restart. Keep credentials and local graph data out of Git.

To build the standalone Windows application, run `bun run build` and start `.\dist\kg-next.exe` from a writable working directory. The executable contains the Bun runtime, application code and native database engine. It uses the current directory for configuration and persistent data.

Run `bun --no-env-file scripts/demo.ts` for an in-memory example with no provider requests. It shows Atlas as the owner in May at revision 2. At revision 3, Birch owns the machine from April through June. The comparison reports only the changed quarter.

Run `bun --no-env-file scripts/governance-demo.ts` for an offline [schema discovery and promotion walkthrough](docs/Schema-Governance.md). The fixture starts with `owns`, learns `operates` as a separate relationship, records a shadow evaluation and shows the same business date before and after promotion.

Run `bun --no-env-file scripts/identity-demo.ts` for the offline [document ingestion and identity walkthrough](docs/Identity-Ingestion.md). It resolves an ambiguous name, follows a two-hop path during a temporary redirect, then replays the earlier answer after withdrawal.

Run `bun --no-env-file scripts/ask-demo.ts` to [ask questions about a synthetic project](docs/Ask.md). The same question produces different cited answers before and after a retroactive correction. The demo also shows how the service handles missing and conflicting evidence.

The service listens on `http://127.0.0.1:8787`. A new graph starts in learned mode with an empty vocabulary. If `KG_ADMIN_TOKEN` is unset, the first start creates a random local token in `data/admin-token`. Protect that file, the database directory, reader grants and `.env` with operating-system access controls.

### Explore and ask

Run `bun start` or the built executable and open [the explorer](http://127.0.0.1:8787/). Adjust the port if you set `KG_PORT`. The React interface uses shadcn components and an assistant-ui thread. Bun builds the client in memory on startup from source. Restart after editing the client. The standalone build embeds the client and font.

The initial **Asset register** is a separate, fictional in-memory graph. It works without a token or model. Try **Who owns Machine M-104?** on May 15, 2026. Open the numbered citation to inspect the source, then switch from revision 8 to 7 and ask again. The answer changes from Birch Industries to Atlas Corp. The date controls when a fact applies. The revision controls what was known.

Choose **Asset register → Connect to local graph** and enter a reader or administrator token for the running server. The browser keeps it in memory and clears the connection and thread when you disconnect or reload. Readers use their granted scopes and an opaque snapshot. Administrators can select scopes and numeric revisions. Refresh loads the latest authorized view. The explorer uses read-only query, schema view and ask requests.

- Drag nodes or the canvas, scroll to zoom and use **Fit graph** to reset the layout. Select an entity for properties and connections or an arrow for evidence.
- Press **Ctrl K** to filter the loaded facts. Each request loads up to 500 ranked hits plus related disputes. When results are truncated, press **Enter** to search the graph for the typed terms. The graph shows up to 60 entities and 150 links. **Table** shows all loaded facts matching the current filters.
- Chat uses the displayed date and knowledge snapshot across authorized facts, independently of canvas filters. Include the entity name in each question. **Local graph** uses the [offline grammar](docs/Ask.md). On a connected graph, choosing **OpenRouter** explicitly enables model planning and evidence selection for subsequent questions when server settings allow it.

Open [Schema](http://127.0.0.1:8787/#schema) to trace a subject type through a predicate to its target type. Choose a type to narrow the diagram. Select a predicate to inspect its definition, follow an example to the graph or see the matching facts in the table. Schema search and filters are independent of the graph's local filters.

The sample and administrator views include the approved catalog at the chosen revision, even for predicates with no loaded examples. **One** allows a single value and **Set** allows multiple values. Reader views show only predicates and value kinds observed in authorized facts. Entity types on either side describe positive, undisputed examples on the selected date. They come from the sample's labels or visible identity memberships. They are not catalog constraints. **Entity** indicates an unknown type. Counts and examples reflect the loaded query, which may be limited or filtered.

### First publication

In a second PowerShell window in the same directory, use this example on a **fresh graph**. The requests are idempotent. On an existing graph, read the catalog first and prepare changes against its current revision. Catalog submissions contain the complete set of approved predicates.

```powershell
$baseUrl = "http://127.0.0.1:8787/v1"
$token = (Get-Content -LiteralPath data/admin-token -Raw).Trim()
$headers = @{ Authorization = "Bearer $token" }
function Invoke-KgRequest($Route, $Payload) {
  Invoke-RestMethod -Uri "$baseUrl/$Route" -Method Post -Headers $headers `
    -ContentType "application/json" -Body ($Payload | ConvertTo-Json -Depth 12)
}

Invoke-RestMethod -Uri "$baseUrl/catalog" -Headers $headers
Invoke-KgRequest "catalog" @{
  operation = "catalog-1"
  base = 0
  catalog = @{
    mode = "seeded"
    predicates = @(@{ id = "owner"; kind = "entity"; cardinality = "one" })
  }
}
$text = "Atlas owns M."
Invoke-KgRequest "publish" @{
  operation = "report-1"
  base = 1
  scope = "public"
  source = @{ id = "register"; revision = "1"; family = "registry"; text = $text }
  claims = @(@{
    subject = "M"; predicate = "owner"; value = @{entity = "Atlas"}
    validFrom = "2026-01-01"; start = 0; end = $text.Length
  })
}
$answer = Invoke-KgRequest "query" @{ subject = "M"; at = "2026-05-15"; k = 2 }
$answer.hits | ConvertTo-Json -Depth 12
```

If you supply an administrator token yourself, use that value for `$token`. The service never returns the token through HTTP.

## API

Use JSON requests with bearer authentication. The [graph contracts](src/contracts.ts) and [question contracts](src/ask-contracts.ts) define accepted fields. Unknown fields fail validation.

| Method and route | Purpose |
| --- | --- |
| GET /health | Returns readiness and embedded engine version. This route is public on loopback. |
| GET /v1/catalog | Returns the current revision and vocabulary. |
| POST /v1/catalog | Publishes a catalog with `operation`, `base` and `catalog`. |
| POST /v1/extract | Sends `{"text":"Atlas owns M."}` to the Mastra agent. Returns untrusted proposals, locally checked quotes and the base revision. |
| POST /v1/entities/links | Publishes evidence for temporal aliases, type memberships, namespaced keys and redirects. |
| POST /v1/entities/resolve | Returns candidates by valid interval, optionally filtered by type and a directed neighbor. Readers can use this route. |
| POST /v1/documents/stage | Extracts proposals from immutable plain text and stores a draft without advancing the graph revision. |
| POST /v1/documents/get | Loads a draft by `stage` with current binding suggestions and any committed revision. |
| POST /v1/documents/commit | Publishes selected proposals with reviewed dates and entity IDs. |
| POST /v1/documents/ingest | Stages a document and either publishes it or returns the draft for review. |
| POST /v1/publish | Atomically records a source revision, up to 250 ordered claims, observations, assertion changes, graph arcs and search work. |
| GET /v1/review | Lists up to 1,000 recent provisional and quarantined observations plus summaries of unresolved predicates. |
| POST /v1/schema/profile | Profiles scalar JSON rows and suggests optional fields and join hypotheses without writing facts. |
| POST /v1/schema/explore | Searches provisional evidence independently of approved facts. Supports `k`, `at`, `query`, `subject` and `predicate`. |
| POST /v1/schema/discover | Returns evidence counts, proposed definitions, candidate matches, held-out examples, scores and blockers. |
| POST /v1/schema/align | Returns advisory alternatives. Definition embeddings and Mastra advice each require explicit opt-in. |
| POST /v1/schema/evaluate | Publishes an audited evaluation. Eligible terms are promoted and replayed atomically when automation is enabled. |
| GET /v1/schema/audits | Returns the latest 100 authorized evaluations and reversals. |
| POST /v1/schema/monitor | Checks new inputs for type and unit failures under the selected catalog release. |
| POST /v1/schema/rollback | Reverses the latest automatic addition when no subsequent accepted data depends on it. |
| POST /v1/schema/crosswalk | Previews and applies a reviewed alias or split to public provisional observations in resumable batches. |
| POST /v1/index/migrate | Administers a side-by-side rebuild and switches the active search generation after verification. |
| POST /v1/replay | Reconsiders an observation after approval. Supply `operation`, `base` and the review row's `uid` as `observation`. |
| POST /v1/query | Selects facts or ranks eligible evidence. Readers and administrators can use this route. |
| POST /v1/ask | Answers a natural-language question with cited claims at one knowledge revision. Readers and administrators can use this route. See [examples and provider controls](docs/Ask.md). |
| POST /v1/schema/view | Returns visible type memberships for up to 1,000 canonical `entities` at `at`. Pass a reader `snapshot` or administrator revision `k` to match an earlier read. Only administrators receive catalog mode and predicate definitions. |
| POST /v1/paths | Traverses directed predicate steps or finds shortest paths between two endpoints. Readers and administrators can use this route. |
| POST /v1/diff | Compares two revisions over the same valid interval and returns both sets of evidence for each difference. |

See [retrieval and governance](docs/Retrieval-and-Governance.md) for graph expansion, analytical questions, type constraints, staged replay and index migration. Example request bodies for the query, paths and diff routes follow in order.

```json
{"query":"machine title","at":"2026-05-15","semantic":"auto","limit":10}
```

```json
{"start":"M","steps":[{"predicate":"owner","direction":"out"}],"at":"2026-05-15"}
```

```json
{"subject":"M","before":2,"after":3,"from":"2026-01-01","to":"2027-01-01"}
```

### Publication and time

- Each graph is a separate database. Use one owning process per embedded data directory. The publisher checks the graph head and fencing generation in its transaction. A stale base returns HTTP 409. Re-read the catalog and relevant facts before submitting a new decision. Retry a lost acknowledgement with the **identical** request and operation ID.
- A source ID and revision are immutable within a scope. Preserve the original text. Evidence offsets are zero-based UTF-16 code units, with an exclusive end. The digest covers the UTF-8 source text. A span certifies the citation location. An administrator must still assess whether it supports the claim.
- The `validFrom` boundary is inclusive. Omit `validTo` for an open end. Accepted timestamps have a timezone with second or millisecond precision. Dates use UTC midnight. A date-only `at` covers that UTC calendar day. Use a timestamp for an instant, or `from` and `to` for an interval. Results give epoch milliseconds clipped to the requested interval. Set `throughout` to true to require undisputed continuous coverage.
- Knowledge time defaults to the captured graph head. Administrators can specify `k` or a UTC timestamp in `asOf`. If commit timing is ambiguous, the request fails with 409 unless `conservative` is true. That returns the confirmed prefix and the revision bounds. The configured clock allowance is an assumption about the host clock.
- A claim has one value, either `{"entity":"Atlas"}` or `{"scalar":42}`. Predicates support entity, string, number and boolean values, aliases, descriptions, one or set cardinality and optional numeric units. Declare the unit in `qualifiers.unit`. Predicate IDs and aliases are case-sensitive.
- Higher authority wins. A tie between distinct values is disputed. Within a domain, `action: "replace"` supersedes equal or weaker claims on the specified interval. A same-authority `assert` preserves alternatives. A `retract` removes the slot for that period, including only the named member for a set. A higher-authority withdrawal can mask a lower-tier value in the combined authorized view. Use `negative: true` for an explicit negative claim.
- Fixed catalogs quarantine unknown predicates. Seeded and learned catalogs preserve unknown terms for review. All modes quarantine incompatible values. By default, evaluation runs in shadow mode. Owners can publish a catalog and replay observations manually, or explicitly enable automatic additions through the [governance policy](docs/Schema-Governance.md). Every schema route requires administrator access. Prior snapshots retain their original interpretation.

### Provider behavior

Use the environment variables in [.env.example](.env.example). Process variables override the working directory's `.env` file. A key enables OpenRouter. The defaults are `openai/gpt-4.1-mini` for structured extraction and `openai/text-embedding-3-small` with 1,024 dimensions for embeddings. Each search generation pins its embedding configuration. [Build a replacement generation](docs/Retrieval-and-Governance.md#change-the-search-index) to change model, dimensions or index width.

The embedding worker sends short assertion renderings, including quotes, only for domains listed in `KG_EMBED_SCOPES`. Its default is `public`. Set the variable to an empty string to disable background submission. Explicit extraction sends the submitted text and approved predicate names. Semantic search can send the search text to OpenRouter when eligible vectors exist. Use `semantic: "off"` for local-only search, or omit the API key to keep the entire app offline.

The document routes require explicit permission to submit source text. Set `KG_DOCUMENT_SCOPES=public` to allow Mastra to send public document chunks and approved predicate names to OpenRouter. The default is empty. The separate `/v1/extract` route sends the administrator's supplied text directly. See [document review and publication](docs/Identity-Ingestion.md) before enabling automated ingestion.

`/v1/ask` defaults to local interpretation and lexical discovery, including when an API key is configured. To enable optional OpenRouter calls, list every selected scope in `KG_ASK_SCOPES` and explicitly request `useModel: true` for planning and synthesis or `semantic: "auto"` for hybrid search. The [question guide](docs/Ask.md) describes the data sent for each operation.

Without a provider, exact, lexical, historical and path retrieval still work. Pending jobs persist and retry after startup. A query reports vector coverage and whether it actually used a query vector. Strict semantic mode returns 503 if the eligible set is missing vectors or the encoder fails. A delayed job must match its original model, content, scope, knowledge end and retry count. It can only fill a closed version after a fresh read of its historical state.

### Choosing a retrieval plan

`KG_RETRIEVAL_PLAN` selects the default for text queries. Override it per request with `plan`. Structured reads without query text stay exact.

| Plan | When to use it | How it searches |
| --- | --- | --- |
| `exact` (default) | Audits and comparisons | Resolves the entire eligible slice, then scores BM25 per scope and full-vector cosine in TypeScript. Leave `prefix` at zero for exhaustive scoring. |
| `history` | Search at any revision using one vector index | Uses SurrealDB BM25 and DiskANN over open and closed versions, filtered by both clocks. |
| `dual` | Search biased toward the latest revision | Uses HNSW for all periods known at the head and DiskANN for older revisions. If a publication overtakes the HNSW scan, the request retries on history at the captured revision. Reader snapshot replays always use history for this plan. |

For example, use the following body with `POST /v1/query` to try the dual plan on the configured graph.

```json
{"query":"machine title","at":"2026-05-15","plan":"dual","candidates":512,"semantic":"auto","limit":10}
```

Each visibility scope gets separate text, current-vector and history-vector indexes. All three are maintained regardless of the read plan. On first startup after upgrading an exact-only database, the service builds indexes from stored versions and existing vectors. A restart resumes an interrupted build by replaying that scope. Allow extra disk space and startup time. Back up existing data before upgrading.

An active redirect keeps native text and vector search available. The service expands matching endpoint IDs and loads competitors and withdrawals for the facts that could merge in each authorized time window. It reconstructs the evidence against the pinned revision before ranking. Path queries follow the corresponding original endpoints through the relation indexes. A query by a projected 64-character fact digest can still need exact scoring because the original rows store their earlier fact IDs.

`KG_RETRIEVAL_BUDGET` defaults to `fixed`. Set `budget` on `/v1/query` or `/v1/ask` to override it for one request. The option applies to text searches using `history` or `dual`. See the [identity and budget benchmark](benchmarks/Identity-Retrieval.md) for measured recall, latency and reproduction commands.

| Budget | Behavior |
| --- | --- |
| `fixed` | Starts with the configured candidate count or the requested result count, whichever is greater. Widens when too few eligible results survive. |
| `adaptive` | Scores small subject-filtered semantic searches directly when at most 128 versions qualify. Otherwise starts with a smaller native shortlist where possible. Widens if full-vector winners come from the last quarter of the prefix shortlist or a late candidate approaches the cutoff. |

This request enables adaptive sizing on a single hybrid search.

```json
{"query":"machine title","at":"2026-05-15","plan":"dual","budget":"adaptive","candidates":320,"semantic":"auto","limit":10}
```

- `KG_INDEX_DIMENSIONS` defaults to the smaller of 256 and `KG_DIMENSIONS`. Set it before the first build. Use `KG_NEXT_INDEX_DIMENSIONS` and the migration route to change an existing index. On a fresh graph with 1,024-dimensional vectors, 512 indexed dimensions and 512 candidates reproduced the strongest 10,000-fact result in the [local evaluation](benchmarks/Retrieval-Benchmark.md).
- `KG_DENSE_CANDIDATES` defaults to 160. The request override `candidates` accepts 1–1,024. The native search starts with at least the requested limit per scope, tries up to 16 distinct search terms, protects exact identifiers, and can grow the dense pool to 2,048 if too few results survive. A positive `prefix` selects the older in-process approximation experiment on `exact` only.
- The database rescores shortlisted vectors at full width. The service loads all authorized competitors and withdrawals for each selected slot, checks time and authority, and fuses lexical and vector ranks with one vote per fact per channel. Native BM25 statistics cover a scope's entire indexed history. Later additions can change the order of historical search hits while their evidence stays pinned to the requested revision.
- Administrator responses include `retrieval` with the requested plan, actual route, candidate counts where available, and any fallback. Inspect `initialPool`, `pool`, `passes`, `expansions`, `reconciled`, `expandedSlots` and `identityWindows` for native searches. `route: "small-subject"` identifies a deliberate bounded exact read. Zero prefixes, uncertain strict coverage and failed index scans can trigger exact evaluation at the same revision. An unavailable query encoder allows lexical search in `auto` mode. Use `semantic: "off"` for offline keyword search. Check `approximate`, `truncated`, `coverage` and `semanticUsed` before interpreting a result. Search cannot establish absence.

### Access and restore

The administrator can write every domain. Administrator reads, identity links and document operations default to `public`. Use `X-KG-Scopes: public,restricted` to request a combined view. For read-only access, point `KG_READERS_FILE` at a protected JSON array. Each entry has a `tokenHash` containing the lowercase SHA-256 digest of a high-entropy bearer token, a `scopes` array and a nonnegative integer `epoch`. Use tokens of at least 24 characters and advance the epoch on policy changes. Reader scopes are server-controlled. Grants are checked again before disclosure. Readers receive an opaque `snapshot` for use on future queries, paths or identity resolution, bound to that reader, graph, scopes and epoch.

**Removal is destructive.** It runs only at startup when configured. Stop the service and prepare a protected, independently retained manifest. Set `KG_REMOVALS_FILE` to its path. The format is `{"format":"kg-removal-v1","graph":"main","tags":[]}`. Generate tags using `subjectTag(entityId)` from [removal.ts](src/removal.ts). These tags are deterministic and require access protection. The service checks claim subjects, entity objects, staged mentions and optional `source.subjects` annotations, then removes entire matching source revisions, their drafts, identity links, observations, assertions, relations, vectors, pending jobs and receipt contents. It blocks covered replay and flags historical gaps in affected scopes.

Restore the data into isolation with the **same current manifest configured before first startup**. Test the resulting graph before exposing it to users. A backup predating a removal cannot discover that removal by itself. An untagged reference in prose, a schema description, copies already sent externally and physical database or backup remnants need separate controls. The feature provides logical removal for declared dependencies. It does not certify physical erasure.

## Build and verification

Run the offline checks from the project root after installation. All three [curated benchmark tiers](data/mixed-corpus/README.md) are included, so the complete test suite runs without downloading the raw datasets.

```powershell
bun run check
bun --no-env-file test ./test
bun --no-env-file scripts/build.ts
bun --no-env-file scripts/smoke.ts --offline-only
```

The smoke test copies the executable to an isolated temporary directory, checks authentication, publishes a correction, restarts the service and verifies historical paths and indexed evidence. Build on the intended platform and rerun the smoke test there.

**Optional paid verification.** With an OpenRouter key configured, `bun scripts/verify-openrouter.ts` makes paid provider calls using synthetic data and an in-memory graph. It checks extraction, embedding and retrieval through HNSW and DiskANN.

### Optional benchmarks

The [mixed regression corpus guide](benchmarks/Mixed-Corpus.md) explains the smoke, core and expanded tiers for MuSiQue, LongMemEval and EMERGE. Only rebuilding the fixtures requires the external source datasets.

Run `bun --no-env-file scripts/preprocess.ts` to compare extraction workloads on the assembled tiers. The [preprocessing guide](benchmarks/Preprocessing.md) covers the offline timing results, bounded OpenRouter comparison and checkpoint replay.

Compare the shortlisted embedders, decision models and rerankers with `bun --no-env-file scripts/evaluate-models.ts --baseline`. See [model evaluation](benchmarks/Model-Evaluation.md) for local scores, OpenRouter connectivity and the staged live comparison.

## Scope of this implementation

Exact requests over 25,000 candidate versions fail with HTTP 413. Indexed queries can shortlist a larger corpus, with a limit of 25,000 authoritative versions to reconcile and 2,048 exact identifier matches per scope. Path traversal expands one authorized frontier at a time, with at most eight steps and 200 visited edges. Partial results cannot prove absence.

The [retrieval benchmark](benchmarks/Retrieval-Benchmark.md) documents local measurements and reproduction commands. Schema automation covers additive public predicates. Type hierarchies, inverse predicates and reviewed mappings are described in [retrieval and governance](docs/Retrieval-and-Governance.md). Production-scale testing, representative human judgments, calibrated routing, model-assisted identity comparison, distributed failover and production access infrastructure remain open. The service uses an embedded privileged connection with server-side policy checks. Keep it on loopback.
