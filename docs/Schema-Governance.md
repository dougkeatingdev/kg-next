# Schema discovery and governance

Start with `bun --no-env-file scripts/governance-demo.ts` from the project root. It runs in memory with synthetic observations and labels, without an OpenRouter request. The example seeds `owns` and then learns `operates` independently. A leased machine can have different owners and operators.

| Revision | Event | Verified `operates` facts |
| ---: | --- | ---: |
| 4 | Three source families have described 30 distinct subjects | 0 |
| 63 | Another 59 independent documents have arrived | 0 |
| 64 | The fixture supplies 59 correct labels in shadow mode | 0 |
| 65 | The owner enables automatic additions | 0 |
| 66 | The policy check publishes the definition and replays its evidence | 89 |

The fixture uses one publication per evidence window and a zero cooldown for speed. Its perfect labels exercise a boundary condition. They provide no estimate of production accuracy.

## Catalog policy

By default, the service records evaluations in **shadow mode**. No data is automatically approved. Fixed catalogs quarantine unknown predicates and prohibit automatic additions. Seeded and learned catalogs retain unrecognized predicates as provisional observations. Only the owner can explicitly change existing meanings or approve aliases. Existing IDs retain their kind, cardinality and unit.

The following `POST /v1/catalog` body works on a fresh graph. For an existing graph, retrieve `GET /v1/catalog`, preserve the complete vocabulary and use the current graph revision as `base`.

```json
{
  "operation": "policy-v1",
  "base": 0,
  "catalog": {
    "mode": "seeded",
    "predicates": [
      {"id":"owns","kind":"entity","cardinality":"set"}
    ],
    "governance": {
      "automatic": false,
      "minFamilies": 3,
      "minSubjects": 30,
      "window": "day",
      "minWindows": 2,
      "cooldownMs": 86400000,
      "minPrecision": 0.95,
      "protected": ["assetId", "clearance"]
    }
  }
}
```

`protected` is an owner-managed list of names that require review. Names are normalized when checking protection. The example adds two protected names. The remaining governance settings show their defaults. `window` accepts `day` for UTC publication days or `revision` for distinct knowledge revisions. The policy can increase the family, subject, window and precision minima. The service requires an explicit catalog release to enable automation.

## Operator workflow

For [type constraints, inverse predicates and reviewed alias or split replay](Retrieval-and-Governance.md#catalog-constraints), use the versioned catalog and crosswalk workflow. The evaluation route below governs new predicate additions.

All schema routes require an administrator bearer token. Use a single `scope` per request, defaulting to `public`, and include that scope in `X-KG-Scopes`. Review and audit listings respect the selected scopes. Read-only tokens cannot access drafts. The catalog is graph-wide, so only `public` evidence can trigger automatic additions. An administrator must decide whether a private term belongs in the shared vocabulary.

1. **Profile structured input.** `POST /v1/schema/profile` accepts a `subjectKey` and `rows` of scalar JSON values. It returns type frequencies, null and missing counts, distinct values, examples, repeated subjects, observed cardinality and possible joins. The endpoint accepts up to 1,000 rows, 64 fields and 32,000 cells within the HTTP body limit. The output is advisory. It never inserts records or changes the catalog.
2. **Collect observations.** Submit reviewed source claims through `POST /v1/publish`. Provide the upstream source family accurately. The service can recognize repeated IDs and identical text, but an operator must establish the independence of upstream feeds. Mastra extraction proposals also require review before publication.
3. **Explore provisional evidence.** `POST /v1/schema/explore` accepts `query`, `predicate`, `subject`, `at`, `k`, `scope`, `offset` and `limit`. Responses are explicitly provisional. Pin `k` across pages. Normal `/v1/query` and `/v1/paths` only return accepted facts. Exploration hides a term when the selected catalog already recognizes it. The original record remains in review history.
4. **Inspect a candidate.** Send `{"scope":"public","predicate":"operates"}` to `POST /v1/schema/discover`. Inspect `proposed`, `alternatives`, `examples`, `blockers` and `holdout`. Omitting `predicate` returns all unresolved terms within the scan limit. Use the returned `k` as the evaluation base. A candidate groups one exact predicate spelling in one scope. Mixed value kinds or units remain visible in that group.
5. **Check related meanings.** Send the same body to `POST /v1/schema/align` for local name, alias and description matches. Review direction and counterexamples. An owner can add an alias for a genuine synonym through a full catalog release, then use `POST /v1/replay` on the original observations. An inverse relationship needs an explicit transformation.
6. **Label held-out examples.** Compare the proposed definition and direction with the original evidence. For each reviewed example submit its `observation` ID and a boolean `correct` to `POST /v1/schema/evaluate`. Identify the reviewer and evaluation dataset. The service calculates the sample size and precision itself. Always retain failures.
7. **Review the decision.** Check the receipt's `evaluation` and the latest 100 events in `GET /v1/schema/audits`. Each evaluation publishes one revision, including shadow decisions. Resend an identical command to recover a lost receipt. A changed input needs a fresh operation ID. If the base is stale, discover again before resubmitting.

Example evaluation body with placeholders for graph-specific values follows. The service accepts partial reviews. Omit already submitted labels on subsequent calls and use the new base.

```json
{
  "operation": "operate-review-1",
  "base": 63,
  "scope": "public",
  "predicate": "operates",
  "reviewer": "reviewer-17",
  "dataset": "operators-december",
  "labels": [
    {"observation": "<64-character observation ID from holdout>", "correct": true}
  ]
}
```

## Promotion rules

- The first complete revision meeting all evidence minima closes the support set. Replayed observations do not add votes. A new revision of the same source ID or a copy with an identical text digest cannot add another independent document. The cooldown starts at the threshold revision's recorded arrival time.
- Later distinct sources provide the evaluation sample. The system chooses one observation deterministically per document, up to 250 documents, before reading labels. It rejects training IDs, foreign IDs, duplicate labels and relabeling. Switching a policy cannot silently move an audited miss into training. The service blocks such a change from authorizing promotion.
- All sampled examples must be labeled. The service uses the exact one-sided 95% Clopper–Pearson lower bound and compares it with `minPrecision`. At the default 0.95 requirement, 58 perfect labels fall short and 59 perfect labels give a lower bound of approximately 0.95049. This statistic assumes representative independent judgments. Reviewer and dataset names are administrator-supplied audit metadata.
- Only new optional set-valued predicates qualify. Ambiguous near-matches, protected or reserved names, mixed kinds, invalid units, negative claims, replacements and retractions require review. Restricted-scope evidence never contributes to a public decision. A model response cannot write a definition or count as a label.
- With `automatic: true` a passing evaluation publishes immediately. The service also checks reviewed terms on startup and every 30 seconds, at most one promotion per pass. This handles expired cooldowns and newly enabled policies. An evaluation with `labels: []` requests an explicit recheck. Set `automatic` back to false to stop future automatic additions.
- The publisher checks the graph revision and writer generation. It commits the evaluation, labels, catalog release, replayed observations, assertions, graph edges, lexical records and embedding jobs together. Replay preserves authority, source spans and valid periods. Exact duplicate evidence is collapsed and a document with a rejected example is excluded. Authorized historical reads before the release preserve the earlier interpretation.
- Discovery and exploration cap a scope scan at 10,000 proposal records. Narrow larger scans by predicate. Automatic replay caps a candidate at 1,000 distinct claims. Larger migrations require an owner-led catalog release and controlled replay. The 1,000-row review display never supplies a partial denominator.

## Model and embedding opt-in

Local alignment is the default. To permit remote advice, configure `KG_ALIGNMENT_SCOPES=public` or another explicit comma-separated list and set the OpenRouter key. This permission is independent of the background embedding worker. Each call to `/v1/schema/align` must explicitly request `useEmbeddings: true`, `useModel: true` or both.

With `public` enabled, `bun scripts/verify-openrouter.ts --alignment` runs an optional paid integration check on an in-memory synthetic graph. It includes extraction, vector search and a case-variant alignment. The check expects a recommendation of equivalence and verifies that the recommendation left the graph revision unchanged.

Definition search sends the draft term, short examples and up to 64 compatible catalog definitions to the configured embedding model. Larger compatible catalogs return HTTP 413. Prefix search selects up to 16 definitions for full-vector rescoring. A zero prefix falls back to full scoring. The Mastra agent sees at most five compatible definitions and up to three short examples. It can recommend equivalent, narrower, broader, inverse, distinct or uncertain. Invalid model selections become uncertain. Review the actual data before authorizing any external submission.

## Monitoring and reversal

`POST /v1/schema/monitor` with `{"predicate":"operates"}` reports arrivals, rejected values, reasons, units and type counts for that catalog release and scope. It separates historical replays from new observations. Supply `k` to examine an earlier release. `partial` flags the 10,000-row monitoring limit. Schema conformance alone cannot measure changes in meaning.

To reverse the most recent automatic catalog addition, submit `POST /v1/schema/rollback` with `operation`, current `base`, the `promotion` revision, `reviewer` and `reason`. The service closes the promoted facts and indexes at the compensating revision, removes the introduced definition and protects the term from the next sweep. Historical queries within the original interval still return the earlier facts. Later catalog edits, dependent accepted writes or missing evidence block this shortcut. Those cases require an explicit migration.

A removal manifest also invalidates affected evaluation records, labels and receipts. Previously released vocabulary remains part of catalog history. Avoid embedding sensitive source content in definition names, descriptions or reviewer metadata.
