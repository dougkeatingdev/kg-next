# Document ingestion and entity resolution

Use this workflow to turn a text revision into cited facts and connect those facts to stable entity IDs. Dates describe when a statement applies. The graph revision (`k`) describes when it was known.

## Try the offline example

From the project root, run the [identity demo](../scripts/identity-demo.ts).

```powershell
bun --no-env-file scripts/identity-demo.ts
```

The demo uses an in-memory SurrealDB and a synthetic extraction response. Two records share the name Avery. An editor assigns the employment claim to `person-1`. A temporary redirect connects the employer Northstar to `org-7`, which has a registered location in Chicago.

| Revision | Answer for the 2026 path from person-1 to Chicago |
| --- | --- |
| 4 | The employer and location records use different organization IDs. No path exists. |
| 5 | The two-hop path through org-7 is valid from April 1 up to July 1, exclusive. Both the source quote and redirect evidence are available. |
| 6 | The redirect has been withdrawn. Reading revision 5 still returns the original path. |

## Submit a document

All routes below take JSON via POST. Follow the [service setup](../README.md) for bearer authentication. An administrator must include the document scope in `X-KG-Scopes`, which defaults to `public`. The service stores the original text and draft in the embedded database. Protect the database and backups accordingly.

**Provider access is opt-in.** To authorize public document submissions, set `KG_DOCUMENT_SCOPES=public` alongside `OPENROUTER_API_KEY` and restart the service. A comma-separated list enables additional scopes. Mastra sends each nonblank chunk and the approved predicate names to the configured `OPENROUTER_CHAT_MODEL` via OpenRouter. These requests can incur charges. `KG_EMBED_SCOPES` separately controls background embedding of accepted claims. Leaving the document setting empty still allows lookup and review of existing drafts.

The following example assumes the catalog approves `employer` as an entity-valued predicate. Use `/v1/documents/stage` to require a review before publishing. The same body works with `/v1/documents/ingest` for automatic publication.

```json
{
  "operation": "notice-42-extraction",
  "scope": "public",
  "source": {
    "id": "notice-42",
    "revision": "1",
    "family": "staff-notices",
    "text": "Avery works for Northstar."
  },
  "validFrom": "2026-01-01"
}
```

The source ID and revision are immutable within a scope. Supply `source.subjects` for known IDs that must participate in removal checks before any model call. The optional `validFrom` and `validTo` are defaults for missing bounds. Use them only when supported by the source. The service leaves missing start dates for review.

- **Stage** returns a durable `stage` ID, the captured graph `base`, catalog revision, model, original source, chunk count, proposals and failures. Staging leaves the graph revision unchanged.
- **Ingest** returns `status: "published"` with a publication receipt, or `status: "review"` with `draft`, `reasons` and `bindings`. Review applies to failed chunks, no proposals, missing start dates, negative statements, nonliteral numeric or boolean values, and aliases requiring an explicit binding. Inspect the receipt for provisional or quarantined observations under the active catalog.
- **Get** accepts `{"stage":"<stage ID>"}` at `/v1/documents/get`. It returns the original draft, a fresh `reviewedAt` revision, candidate bindings at that revision and the committed revision when present.

Unregistered names become literal entity IDs during automatic publication. Two unrelated people with the same spelling can be conflated. Use staging and reviewed IDs when names are ambiguous or sources use different identifiers. A model proposal never creates an authoritative alias or redirect.

## Review and commit

For an optional model check of prior relationships, see [decision gates](Retrieval-and-Governance.md#decision-gates). Flagged drafts require a named reviewer.

Use `/v1/documents/commit` with the returned stage ID and a checked graph revision. This example assumes proposal zero is the employment statement. Substitute the actual stage ID and base.

```json
{
  "operation": "notice-42-review",
  "stage": "<64-character stage ID>",
  "base": 2,
  "reviewer": "directory-editor",
  "selections": [
    { "index": 0, "subjectId": "person-1", "objectId": "org-7" }
  ]
}
```

Selections use zero-based proposal indexes. An editor can supply corrected `validFrom` and `validTo` bounds. Entity overrides require a named reviewer. A scalar cannot be converted to an entity. Suggestions are limited to the document's own scope and effective interval. A reviewer can select a new stable ID when all suggested matches are incorrect. The administrator's evidence retains the original mentions, quote, offsets, chunks, model, stage, proposal index and reviewer. Reader responses omit the internal document metadata.

Omit `selections` to commit all eligible proposals. A partially failed extraction requires an explicit subset. A successful commit consumes the stage, including when only a subset was selected. To revisit other proposals, prepare another stage with a new operation. Inspect every quote for meaning and applicability. Matching text alone establishes its location.

## Publish and resolve identities

Use `/v1/entities/links` to publish reviewed changes. Each link cites an interval and a span in the supplied source. The following independent example assumes a graph at revision 1.

```json
{
  "operation": "directory-1",
  "base": 1,
  "scope": "public",
  "source": {
    "id": "directory",
    "revision": "1",
    "family": "registry",
    "text": "Avery is person-1."
  },
  "links": [
    { "entity": "person-1", "kind": "alias", "target": "Avery",
      "validFrom": "2026-01-01", "start": 0, "end": 18 }
  ]
}
```

| Kind | Meaning of `target` | Resolution rule |
| --- | --- | --- |
| `alias` | Name or spelling variant | NFKC normalization, lowercase and collapsed whitespace. Multiple entities may share a name. |
| `type` | Type ID | Exact membership filter. Multiple types may apply. |
| `external` | External key | Requires `namespace`. Within a visible interval each key has one owner and each canonical owner has one key per namespace. |
| `redirect` | Canonical entity ID | Follows the directed chain to its terminal ID. Cycles and conflicting targets at the winning authority fail with HTTP 409. |

Use `action: "assert"` for a new link, `"replace"` to supersede an earlier value, and `"retract"` to withdraw it for the specified interval. Supply an updated base, distinct operation and supporting source for each change. A redirect projects both ends of relationships at read time. Original assertions stay intact. Competitors for a single-valued predicate are compared again after projection, and tied values remain disputed. Conflicts that arise only when scopes are combined fail on the combined read.

Readers and administrators can use `/v1/entities/resolve`. These are independent request bodies.

```json
{"mention":"Avery","at":"2026-05-15"}
```

```json
{"external":{"namespace":"hr","key":"101"},"at":"2026-05-15"}
```

```json
{
  "mention": "Avery",
  "type": "Employee",
  "neighbor": { "predicate": "employer", "direction": "out", "entity": "org-7" },
  "from": "2026-01-01",
  "to": "2027-01-01"
}
```

Each returned window reports `resolved`, `ambiguous` or `unknown` plus candidates and their supporting links. Status uses the full candidate count before applying `limit`. The lookup covers registered identities. Supplying an external key takes precedence over any name, including when the key is unknown. A directed neighbor must be supported by an authorized, undisputed positive relationship for the same interval. Administrators may pin `k` or `asOf`. Readers can reuse the returned opaque `snapshot` on queries, paths or resolution calls.

## Limits and recovery

- Text accepts up to 250,000 UTF-16 code units. Spans are zero-based with an exclusive end. The default chunk size is 12,000 with 512 units of overlap. Custom sizes range from 256 to 60,000. Overlap cannot exceed 4,096 or one third of the chunk size. The limits are 64 chunks and 250 distinct proposals. Duplicate extractions of the same absolute span coalesce.
- Retry a failed request with the same body and operation. Concurrent identical staging requests in one process share provider work. A stored stage survives restart. A crash before storage may require another provider call. To retry failed chunks after a stage has been saved, start a new operation.
- A stale base returns HTTP 409. Retrieve the draft, inspect fresh bindings, and submit the reviewed commit against the current head. A changed catalog requires a new extraction operation. An identical successful commit returns its original receipt.
- Native retrieval expands the original identifiers of shortlisted facts and reconciles competing values across authorized identity windows. Path traversal uses relation indexes for each reachable frontier. Narrow the interval, subject or predicate on HTTP 413. Identity resolution caps the input at 25,000 links and 1,024 time windows, with separate work limits. Treat truncated candidate lists and partial paths as incomplete.
- Startup removal covers staged mentions, declared subjects, linked entity endpoints and matching source revisions. Free-text references can be missed. See the [removal and restore guidance](../README.md#access-and-restore).
