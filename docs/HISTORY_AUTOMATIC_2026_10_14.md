# Automatic original history — 2026-10-14

The earlier qualification below is retained as historical evidence. Main
integration and the current automatic production delivery are recorded in
[the production report](HISTORY_PRODUCTION_2026_10_14.md).

This scoped change replaces the earlier explicit conversation publication flow.
Users and Home do not maintain the index. The platform catches up at startup,
observes new messages, scans supported connected native archives and resumes
interrupted projection. Original conversation identity and ordinary source
authority remain with their existing owners.

## Legacy reference

Protected `berry/` was inspected read-only. It already implements the essential
automatic lifecycle; the previous explicit-publication approach missed that law.

| Legacy owner | Relevant mechanism | Current owner |
| --- | --- | --- |
| `berry/composition/runtime.ts:742` | Starts SemanticIndex with the machine; joins close | Machine attachment and Communication |
| `berry/indexer/feed.ts` | Source identity, snapshots, invalidation and reconnect | History invalidation; installed native source contribution |
| `berry/indexer/semantic.ts` | Coalesced startup/catchup, incremental coverage, retries and query boundaries | `machine/history-search.ts` |
| `berry/indexer/sidecar.ts` | Stage before coverage; durable progress; disposable derivation | Existing Content and private State rows/checkpoints |
| `berry/world/recall.ts` | Verified original bytes and exact bounded spans | `history-read.ts` and original source owners |
| `berry/tests/recall.test.ts` | Restart, incremental reads, interrupted indexing and scope isolation | History search, original recall and native session tests |

Legacy can index its reachable graph and use a configured embedder or lexical
fallback. The current change deliberately covers original public conversation
text with the existing deterministic BM25 scorer. It does not claim semantic
embedding parity, all-graph indexing, private-state retrieval, media interpretation
or automatic classification into projects. Existing vector Recall remains intact.
No legacy runtime or data was modified.

## Ownership and correction

The machine owns observation, bounded projection, atomic position advancement,
restart and shutdown. Installed ACP owners contribute read-only list/capture
operations; they retain native profile identity, approved project directories,
durable process receipts and exact cancellation. Foreground native work aborts
and joins its background read. Source failure does not stop later sessions or
local Berry indexing. Unknown process cleanup stays unavailable.

Search is `machine.history.search`, with ordinary authored `search_history`,
`read_history` and `open_history` routines. The automatic projection has no public
corpus mutation capability. Query checks the actual admitted caller's permissions
and the original source, then verifies the returned bytes. Publication and manual
corpus management disappear from Home. The previous task's metadata-only Recall
version bump is removed; both readers share the original BM25 implementation.

The expanded negative test exposed a host-ceiling error in the first automatic
candidate: a narrow caller could use the host's wider history grant. Search and
original reads now intersect the captured resource ceiling with the actual
calling execution's permissions. The original failed test remains evidence.
A prior source-reader fixture also depended on that wider host ceiling to read
Home's model-backed conversation. It now uses an ordinary public notes source
within its actual authority; the denial was not relaxed.

## Contract and qualification

The maintained operational contract and bounds are in
[`bundles/recall/history/README.md`](../bundles/recall/history/README.md).
Checks cover startup, invalidation, idle behavior, restart without rereading old
messages, interrupted atomic batches, Unicode spans, offline/changed/deleted
native archives, source withdrawal, foreground priority, known-hash isolation,
forged transcript inputs and narrowed caller grants.

`evals/suites/history-recall.json` builds and runs the actual packaged Windows
application in isolated profiles. The controlled journey searches an archive
without publishing it, verifies the original, opens it, continues once and reopens
the same instance. The live journey asks real Home for a marker absent from Home,
verifies its source, opens it and continues through the UI. Source conversations
and native peers are controlled; this is not a live Claude/Codex quality claim.

Exact final source, built artifact, selected checks, trial outcomes and bounded
model usage are recorded in `artifacts/history-recall/automatic-verified.json`.
The earlier explicit report and all failed/superseded candidates remain evidence
at their own revisions. No full-platform or native-process-stability claim is made.
Production delivery status is recorded separately from build/test success.

Final product source is `b5fda60803269249fe2b647b21a177df765399d7`, captured as
`fbef3ea0fb1b92ddc9d23d63b8e02960ab88a8b5cb54d9f323cf4f33df8599b1`.
The actual rebuilt Windows distribution is
`sha256:038ebf9f1fb8919012fd9ad987db5671955782e2018d83eba758fe9791754012`.
All 33 changed product inputs match both that capture and the packaged runtime.
Both typechecks, the 593-file architecture check and 73 selected tests pass.

`automatic-qualification-3` passes both actual desktop journeys, then retains
an isolated Recall worker exit 139 without a report. Canonical
`automatic-qualification-4` resumes the same source and artifact, reuses only
verified passing receipts and passes the remaining Recall scenario. This is a
successful resumed qualification, not a clean original cohort or crash repair.

`automatic-live-2` passes on the final artifact with four real Home requests,
zero publication calls, the original instance and USD 0.104770 estimated usage.
Both automatic live trials together use eight requests and USD 0.240604 estimated,
with zero pending, outstanding, unknown or unpriced usage. The final screenshot
was inspected: Home reports the verified original and the dock visibly contains
the new response from that same conversation. The first live trial's earlier
artifact is superseded and does not qualify the narrowed-authority repair.

The work is committed in `work/history-retrieval-20261014`. These are isolated
builds and profiles. This task has not merged the change into main or replaced
the user's installation, profiles, configuration, grants or credentials.
