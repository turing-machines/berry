> Historical qualification of the earlier explicit-publication design.
> Superseded by automatic history indexing; these original receipts remain evidence
> for their own source and artifact, not the current automatic implementation.

Current main integration and automatic installed delivery are recorded in
[the production report](HISTORY_PRODUCTION_2026_10_14.md).

# Original conversation recall foundation

The foundation joins existing conversation owners to the existing Recall corpus.
It lets Home find an explicitly published earlier conversation, check its exact
original text, open the original conversation and let the user continue there.
History remains the source; Recall remains a rebuildable, explicitly populated
search projection. No project registry, second memory store, automatic crawler,
graph or inferred access hierarchy is introduced.

## Contracts and ownership

| Responsibility | Existing owner and added operation |
| --- | --- |
| Berry conversation identity and append order | Control; `machine.execution.read` reads a bounded original message prefix across continuations |
| Native session identity and environment | ACP component; its separate `history` capability captures `session/load` replay without prompting or opening a Berry conversation |
| Original retained bytes | Content, immutable transcript chunks and their original owner's capture receipt |
| Current searchable membership | Recall; bounded passage metadata carries source identity, title, role and supplied harness/project context |
| Model-facing workflow | `berry/history-recall@1`: `read_history`, `publish_history`, `search_history`, `open_history` |
| Navigation and continuation | Existing presentation, Agent, Control and ACP session mechanisms |

Reads check original conversation access. A known content hash or search result
does not confer permission. Native replay denies permission callbacks and supplies
no client filesystem, terminal or MCP capabilities. Exact rereads use the retained
capture rather than starting another native load. A partial replay stays partial.

Publication deliberately copies text into the chosen corpus's access scope.
Revoking source access does not erase that copy. Original rereads and opening
still check their respective owners. Existing Recall updates remove membership;
accepted History is not rewritten.

The standard Assistant imports the four routines and supplies a bounded lexical
corpus. Semantic retrieval uses the existing embedding/index mechanism when
explicitly selected and completely indexed. Lexical retrieval needs no embedding
call. Current ACP and Recall packages become version 3 while preserving their
version 2 descriptors and bindings. Existing installations require ordinary
reviewed package/source updates and explicit grants; this change does not upgrade
or broaden them automatically.

The detailed bounds, locators, coverage and refresh contract are in
[`bundles/recall/history/README.md`](../bundles/recall/history/README.md).

## Qualification

The actual Windows distribution was built from captured source
`aad276ed8f17309504b46e7808483d3a170aaee9403ca8f9f089e8d71e66f5a5`.
Its artifact identity is
`sha256:6d42ddf6a24c979ba1aa29406f63cac8d2d909475538fe4b178fe95b0a7b396e`.
All 34 owned runtime/package files still match that artifact after the final
fixture corrections. Later edits affect evaluations and documentation only.

- Both TypeScript checks and the 590-file architecture check pass.
- The nine-file focused cohort passes all 66 tests. The final fixture changes
  pass both TypeScript checks, architecture and 12 relevant tests again.
- `controlled-5` passes all three scenarios: original history round trip through
  the packaged Windows UI, native session continuation/reopening, and existing
  Recall lexical/vector contracts. ACP processes and inference are controlled.
- `live-3` passes with the actual packaged Home and a live model: search for a
  marker absent from Home, reread the exact original, open the source, send a new
  message through the dock and verify the same instance. The source conversation
  is controlled; this does not certify a live Claude/Codex provider. Four requests
  cost USD 0.139330 estimated, with no pending, outstanding, unknown or unpriced
  usage and no evidence gaps.

Original failed attempts remain evidence. They include Windows fixture dependency
closure errors, an overly specific visible-text assertion and a duplicate History
evidence filename. `live-2` completed the behavior but remains inconclusive due to
that evidence-name collision; it is not relabeled as a clean pass. Three live
attempts made 14 requests costing USD 0.463932 estimated in total. An earlier native
Node SIGSEGV also remains recorded; no native-stability or full-suite claim is made.

Machine-readable receipts are under `artifacts/history-recall/verified.json`;
original qualification, controlled and live trial directories are retained there.

## Reproduce and use

Run from the isolated `work/history-retrieval-20261014` worktree:

```sh
npm run eval -- qualify evals/suites/history-recall.json \
  --output /absolute/new/qualification --native-source /mnt/c/Berry
```

The optional live scenario is `evals/scenarios/history-recall-live.ts`; supply an
input JSON file containing an explicit `budgetUSD`, a verified `--desktop` artifact
and the normal credential environment. Live spending is estimated, not a hard cap.

In an Assistant prepared from this source, ask it to list recent conversations,
select one and make it searchable in Recall. It must follow returned publication
cursors to finish the selected prefix. Then ask for a fact from that conversation,
have it verify the original and open it. Continue by typing in the opened pane.
The evaluated example is a marketing conversation, independent of a code project.
Conversation titles and project paths are descriptive; exact source identities
determine reads and continuation.

This task remains in its requested isolated worktree. Main and the user's default
installed application were not updated. Concurrent default-app deliveries still
use older platform Tool names, while current main has a separate pending naming
refactor. Shipping this candidate wholesale would also ship those unrelated
contracts. Integration must combine this owned patch with the accepted naming
release, preserve the then-current desktop delivery, qualify that combined source
and use ordinary reviewed package/source updates. No production data, grants,
credentials or selected conversations were changed by this task.
