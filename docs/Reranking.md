# Reranking and evidence selection

[Architecture](Evidence-Model-Architecture.md) · [Decision gates](Retrieval-and-Governance.md#decision-gates) · [Provider controls](Ask.md#optional-evidence-models) · [Evaluation results](../benchmarks/Model-Evaluation-Results.md)

**Goal** — Improve which eligible statements reach the user when several search results compete for limited space. Preserve the authorized graph view and all supporting evidence. Reranking belongs between deterministic ranking and evidence selection inside composition.

## The three different limits

The graph's retrieval pool, the list sent to a provider and the final answer limit serve different purposes. Tuning one changes a different source of error.

| Layer | Current behavior | Question to measure |
| --- | --- | --- |
| Graph retrieval | Exact, history or dual plan. The native dense candidate setting defaults to 160. [Adaptive expansion](../src/budget.ts) can widen a native shortlist. | Did a required fact survive vector search, time filtering, identity resolution and reconciliation? |
| Ask collection | [Text search](../src/ask-retrieval.ts) uses up to three distinct terms. Each asks for at most the smaller of 36 and three times the answer limit. Collection caps ordinary and disputed candidates separately at 64. | Was the required segment collected? Did a small answer limit shrink the pool too far? |
| Evidence scoring | The first 12 positions of the deduplicated order define the window. Exact matches take positions inside it. At least two movable statements are required. | Was enough of the right evidence available for a permutation to help? |
| Final selection | The answer limit is 1–12, default 6. Optional chat selection sees at most 12 candidates. A dispute takes its own path. | Did selection retain support, time boundaries, source witnesses and exact matches? |

The consensus design suggests testing a 24-candidate rerank window for top 10. The running service uses 12. Evaluate a larger window as a **separate offline experiment** after measuring misses at 12. A larger provider window alone cannot help if collection supplied only three candidates.

## Baseline order and evidence identity

[Graph ranking](../src/search.ts) computes lexical ranks within scope and retains the best ordinal for a fact. It combines reciprocal lexical and dense ranks, each with a constant of 60. A missing branch contributes zero. Only surviving segments supply votes. Exact identifiers take priority. Multiple source versions of one fact cannot buy additional votes in the same branch.

[Ask ranking](../src/ask-evidence.ts) operates on the segments that remain. It sorts by relevance, minimum supporting authority, interval coverage, distinct source digests, start time and a stable key. It collapses duplicate ordered fact sequences with the same bounds. The same fact in January and July remains two candidates. A path retains every edge and identity proof.

Today the collector adds one point for an exact match and the composer finds the first relevance below one. This relies on the numeric scale of fusion. **Proposed change** — carry an explicit exact-match flag and a request-local candidate identifier through collection, deduplication and selection. If two searches find the same interval and fact sequence, retain exact status from either. Keep the current evidence tie-breaks. Changing a ranking formula must never turn an exact hit into a movable one.

## Eligibility and bypass order

Apply the following rules in order. Configuration and authorization checks still precede the first graph read for explicitly requested provider capabilities.

| Condition | Action | Reason |
| --- | --- | --- |
| Provider use denied or current grant differs | Abort without sending more data or returning evidence | A call failure and revoked access require different responses |
| Ambiguous entity or clarification plan | Return the existing ambiguity response and authorized choices | Relevance cannot choose an identity |
| Any collected dispute | Return ranked disputed alternatives even when the answer limit is one. More than 24 conflict bundles requires a narrower question. | A majority or high score cannot settle a conflict |
| Empty evidence | Preserve insufficient or partial status | No valid ranking input exists |
| Lookup, directed path or exhaustive operation | Keep deterministic order | Exact answers and required traversals have independent completeness rules |
| Search with fewer than two movable rows, oversized text or no time left | Keep the baseline | No valid, useful call fits |
| Eligible search | Submit at most one bounded list if requested and permitted | Preserve a known maximum call count |

**Proposed additional skip.** When protected hits already fill the answer limit and chat selection cannot change the returned set, skip the request. During experiments count this as a skip, never as a successful zero-latency provider response. For partial searches, a score may improve the visible subset, but the partial indicator must survive.

## Provider contract and reconstruction

1. Freeze the full baseline order. Split it into an exact prefix, a movable slice ending at position 12 inclusive and the untouched tail. All positions in this explanation are one-based. Provider indices are zero-based and relative to the submitted slice.
2. Render each movable bundle with [describe](../src/ask-evidence.ts). Include subject, relationship, value, negation, relevant qualifiers and any narrower validity period. Preserve the whole bundle. The existing representation omits a date prefix for a bundle covering the entire requested interval. Evaluate explicit range context as a versioned change if date-sensitive errors recur.
3. Send only the question and ordered rendered strings through the [reranker adapter](../src/reranker.ts). Ask for as many results as submitted rows. Maintain the local index-to-candidate map even when two strings are identical. Do not send source quotes, graph IDs used only for tracking, raw vector values, review history or hidden alternatives.
4. Require a finite score and one unique integer index for every submitted row. Sort by descending score, then original position. Reject missing, foreign, repeated or fractional indices. The workflow checks the permutation again. An invalid response discards the entire proposed order.
5. Replace only the movable slice for an applied run. In proposed shadow comparisons, retain both orders locally for measurement and return the baseline. Keep the tail and protected prefix stable. Never add an uncalibrated relevance score to reciprocal rank, source authority or decision probability.
6. Select whole bundles and rebuild citations from the original objects. The presenter uses an immutable witness for each supporting assertion, including identity links. It checks source spans and caps citations at 128. Reject unrenderable evidence instead of displaying uncited text.

### Worked search

Suppose a search for Atlas has one exact result, three movable results and a limit of two. Each letter identifies a local evidence object.

| Position | Baseline | Sent index | Applied order if the provider prefers C, B, D |
| --- | --- | --- | --- |
| 1 | A, exact Atlas identifier | Excluded | A |
| 2 | B, Atlas North | 0 | C |
| 3 | C, Atlas South | 1 | B |
| 4 | D, Atlas West | 2 | D |

The valid permutation is 1, 0, 2. Local selection returns A and C with their original witnesses. More candidates remain, so the response is partial. A duplicate index such as 1, 1, 2 restores A and B. A subsequent low shadow probability cannot remove either selected claim.

## Interaction with synthesis

**Current gap.** Exact hits stay ahead during reranking. When `useModel` is enabled, chat synthesis can subsequently choose arbitrary valid search IDs from the first 12 or abstain. The ranking guarantee alone does not ensure final inclusion. On structured reads, the composer appends omitted alternatives before applying the limit and sorts the selected rows by effective time.

**Recommended selection rule.** Preserve explicit abstention or clarification. For an answer on a search with protected hits, reserve the first slots for the protected prefix in baseline order, then fill unused slots from unique, valid selected movable IDs. Never include a candidate beyond the submitted selection window. If protected results alone overflow the limit, retain the deterministic prefix and report partial coverage. Require separate validation of this change with chat enabled. A forced exact match can be irrelevant to a broad text search, so inspect those losses before enabling the policy. An explicit structured lookup is always the preferred route for unambiguous identifiers.

For a question about every owner over a year, an Atlas period before April and another from July cannot prove uninterrupted ownership. A May correction introducing Birch must remain independently visible. Use a structured timeline for exhaustive requests. A top-ranked subset can support only the intervals that it actually contains.

## Decide when to spend a call

Initially compare always-off and always-on **within eligible searches**. Record the number of candidates at the selection boundary, agreement between lexical and dense leaders, rank gaps, distinct time windows, source diversity, remaining time and provider queue delay. Evaluate a simple local rule that prioritizes disagreements or close alternatives at the cutoff. Use development data to set cutoffs and compare its skipped improvements with always-on scoring.

A remote classifier in front of every remote reranker adds a second round trip even when the first classifier saves little work. Defer that design until an experiment shows a net benefit at the same quality and tail latency. Prefer a small local policy for the fast path. Keep experiments on query expansion independent of reranking so a larger pool cannot masquerade as better ordering.

## Diagnose a lost answer

| First point at which required evidence disappears | Investigate first |
| --- | --- |
| Absent from authorized exact reference | Corpus coverage, extraction, publication, dates, identity or grant |
| Present in reference, missing from retrieved set | Candidate depth, lexical analysis, vector freshness, embedding or index recall |
| Retrieved but outside the movable window | Fusion, deduplication, window size or excessive fragmentation |
| Available in the window but demoted | Representation, reranker or original tie-breaking |
| Ranked in the answer set but absent from the response | Synthesis, answer limit, temporal grouping or rendering |

Compare before and after on the same K and grant. If the original source has been removed or authorization changed, end the comparison and discard affected derived records.
