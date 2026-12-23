# Ask the graph

`POST /v1/ask` returns a natural-language answer, the underlying claims and their source spans. Each question runs at one knowledge revision, even if an editor publishes a correction while the planner is running.

## Try it locally

From the project root, run the [offline demo](../scripts/ask-demo.ts).

```powershell
bun --no-env-file scripts/ask-demo.ts
```

The demo creates a synthetic project in memory and asks who was responsible for Project Atlas in March 2026 and which organization they reported to. At revision 2, Avery reports to Northstar for the entire month. At revision 3, a correction changes the reporting organization on March 15.

> 2026-03-01 through 2026-03-14 — Avery is responsible for Project Atlas. [1] Avery reports to Northstar. [2]
>
> 2026-03-15 through 2026-03-31 — Avery is responsible for Project Atlas. [3] Avery reports to Birch. [4]

The demo then asks about an unknown project and introduces a competing report. No part of this demo needs credentials, an external database or a running server.

## Ask over HTTP

Start the service and use the [first publication example](../README.md#first-publication) to populate a fresh graph. With the same PowerShell variables, ask about the machine from that example.

```powershell
$request = @{ question = "Who owns M on 2026-05-15?" } | ConvertTo-Json
$result = Invoke-RestMethod -Method Post -Uri "$baseUrl/ask" -Headers $headers -ContentType "application/json" -Body $request
$result.answer
$result.citations | Format-Table id, source, revision, start, end, quote
```

For the project example, the graph must contain approved `responsible_for` and `reports_to` entity predicates and matching facts. The first step traverses `responsible_for` from the project to the person. The second follows `reports_to` from the person to the organization. The answer includes only the intersection of their effective periods.

```json
{
  "question": "Who was responsible for Project Atlas in March 2026 and which organization did they report to?",
  "k": 3
}
```

For an administrator's wall-clock cutoff, use a timestamp with a time zone. This example asks what the graph knew on June 30 about March, using a separate validity interval.

```json
{
  "question": "What is the employer of Avery?",
  "from": "2026-03-01",
  "to": "2026-04-01",
  "asOf": "2026-06-30T18:00:00Z"
}
```

| Field | Meaning |
| --- | --- |
| `question` | Required, 1–2,000 characters. |
| `at` or `from` and `to` | An ISO date covers a UTC day. A timestamp covers one millisecond. An interval includes its start and excludes its end. Without a specified or inferred time the service captures the current instant. Conflicting request and question dates are rejected. |
| `k` or `asOf` | Administrators may select a revision or a zoned knowledge timestamp. An uncertain commit boundary returns 409 unless `conservative: true` requests the last confirmed revision. |
| `snapshot` | Readers can pass the opaque token returned by a previous read. It binds knowledge time to the graph, reader and grant. Supply the desired valid time again. |
| `limit` | Number of answer candidates, 1–12, default 6. A path can contribute multiple cited statements. Disputes bypass this limit to avoid hiding competing evidence. |
| `useModel` | Defaults to `false`. Set to `true` to ask Mastra to plan and select evidence through OpenRouter. |
| `rerank` | Defaults to `false`. Set to `true` to rerank eligible search candidates using `OPENROUTER_RERANK_MODEL`. |
| `decision` | Defaults to `"off"`. Use `"shadow"` to measure sufficiency or `"gate"` for [calibrated abstention](Retrieval-and-Governance.md#decision-gates). |
| `analytics`, `context` | [Count, timeline, comparison or grounded follow-up](Retrieval-and-Governance.md#analytical-questions). |
| `expand` | [Extend search results](Retrieval-and-Governance.md#expand-search-results) with one or two graph hops. |
| `semantic` | Defaults to `"off"`. For text discovery, `"auto"` allows vectors with lexical fallback. `"strict"` requires available embeddings and a working encoder when matching candidates exist. |
| `budget` | Optional `"fixed"` or `"adaptive"` override for [native text discovery](../README.md#choosing-a-retrieval-plan). Administrators can inspect each decision under `trace.reads[].retrieval`. The graph configuration controls the retrieval plan. |

### Interpretation and evidence

The [Mastra workflow](../src/ask.ts) pins the catalog and graph revision, interprets the question, retrieves evidence and composes the response. The planner can request a lookup, a directed path, text discovery or clarification. It has no write tools or access to raw database queries. The service checks each predicate, direction, entity mention and time interval before execution.

The default local grammar covers questions such as `Who owns M?`, `What is the capacity of the owner of M?`, `Where is Avery's employer located in March 2026?` and `Find Northstar`. It understands ISO dates, `today` in UTC, English month and year, and a zoned timestamp after `as of` or `as known at`. Specify a year for a month. Broader phrasing may require model planning or clarification.

A unique alias resolves within the authorized interval. An ambiguous alias returns candidate IDs in `choices`. Repeat the question with a specific ID. Unregistered literal IDs remain usable. If an alias applies during only part of the interval, missing periods stay unresolved. Aliases and redirects have their own supporting citations.

The service applies authority rules before ranking, retains conflicting evidence, and orders candidates by retrieval relevance, authority, temporal coverage and supporting source digests. A directed path may contain up to four steps, including a final outgoing scalar property. Traversal shares a 200-edge budget across at most eight identity periods. Up to eight scalar endpoint reads and three distinct text searches are permitted. Sparse text results trigger additional planned search terms. Each question is independent.

### Read the response

| `status` | Interpretation |
| --- | --- |
| `answered` | The returned statements have supporting evidence. Check each statement’s effective interval. |
| `ambiguous` | Specify a name, relationship or date more precisely. `choices` can contain up to eight matching IDs. |
| `insufficient` | The available evidence did not establish an answer. This does not prove absence. |
| `conflict` | Competing claims prevent a single answer. Inspect `disputed` on individual claims. |
| `partial` | A limit, identity gap or historical removal affected the available result. Avoid treating the answer as exhaustive. |

`claims` contains one entry per fact with `text`, `pathIndex`, `from`, `to`, `disputed` and `citationIds`. Statements in one path share the same effective interval. `citations` identifies each supporting fact or identity link, including its source revision, digest, quote and exclusive UTF-16 offsets. Times in the response are UTC epoch milliseconds. Whole-day ranges in the answer display the last included date. The service cites one witness per supporting assertion.

Administrator responses include `trace` with the normalized plan, timings, retrieval routes, traversal counts, model calls, embedding requests and usage. Chat token counts and costs come from provider metadata. Missing measurements are `null`. Total cost is also `null` if the embedding adapter cannot report cost for a request. Reader responses omit traces, internal review metadata and numeric revisions.

## Optional provider access

To authorize public questions, set `KG_ASK_SCOPES=public` alongside the existing `OPENROUTER_API_KEY` and restart the service. Every selected scope must be on the list. Administrators select scopes with `X-KG-Scopes`. Reader grants come from the server. The service rechecks grants before model or embedding calls and before returning evidence.

```json
{
  "question": "Which organization employed Avery in March 2026?",
  "useModel": true,
  "semantic": "auto"
}
```

Provider calls may incur charges. Planning sends the question, current UTC date, and approved predicate IDs, aliases and types. Synthesis sends the question and up to 12 candidate statements. It selects sentence IDs or abstains. The backend renders the cited text and rejects unknown IDs. Source quotes, raw drafts and review metadata are excluded from synthesis. Semantic text discovery may separately send search phrases for embedding. A request can use up to two chat calls and three query embeddings.

## Optional evidence models

Set `KG_ASK_SCOPES` and configure either or both model IDs in the service environment. Example settings for testing are `OPENROUTER_RERANK_MODEL=mongodb/rerank-3-lite` and `OPENROUTER_DECISION_MODEL=typesafe/jev-1.16`. Each step requires an explicit request flag, an API key and approval for every selected scope. A request can add one rerank and one decision call independently of `useModel`.

```json
{"question":"Find Atlas","rerank":true,"decision":"shadow","limit":3}
```

The reranker sees the question and eligible statements within the top 12 search candidates. Exact hits stay ahead of this pool. Lookups and directed paths retain deterministic ordering. The classifier receives only the question and selected statements. In shadow mode it records a probability in the administrator trace without changing the answer, citations or publication state. Conflicts and ambiguous results bypass both steps.

The per-call deadline is `KG_EVIDENCE_TIMEOUT_MS` (1,500 ms by default). Invalid responses and timeouts preserve the prior ordering and leave usage unknown. A failed authorization check aborts the request. Oversized inputs skip the optional call. See [model evaluation](../benchmarks/Model-Evaluation.md) for the selection procedure.

The model can misinterpret intent even when citations are correct. Check the plan and evidence for important answers. Use the [structured query and path endpoints](../README.md#api) when the exact predicates and directions are known.

To run only the synthetic question tests, use the following command.

```powershell
bun --no-env-file test ./test/ask.test.ts ./test/ask-http.test.ts ./test/ask-local.test.ts ./test/ask-model.test.ts
```
