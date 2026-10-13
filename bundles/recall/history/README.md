# Conversation recall

The machine automatically indexes original public conversation text while its
host runs. Startup catches up with existing History. Invalidation catches new
Berry messages; durable checkpoints resume interrupted work. Supported enabled
ACP sources are scanned in the background. Neither the user nor Home publishes
history, chooses a corpus or asks an agent to maintain the index.

`berry/history-recall@1` exposes three ordinary routines:

- `search_history` searches accessible original history and returns verified text,
  exact source locators, titles, native project directories and coverage.
- `read_history` reads a selected permitted conversation or verifies the exact
  original span returned by search, without navigating or prompting.
- `open_history` presents the original Berry instance or opens the selected native
  session through its original harness. The user continues in that conversation.

## Ownership and access

History remains the source of truth. `HistorySearch` is owned by the machine
attachment through Communication. Its derived rows and atomic progress records
use existing Content and private State namespaces. They are not copies published
into a shared user corpus. Search checks original conversation access for every
source and again before returning original bytes. Metadata visibility alone, a
known hash, a result or a locator grants no read or continuation authority.

Only public message text and admitted output transcripts are projected. Private
model state, progress/control messages, arbitrary references and media are not
traversed. Search and explicit Recall share deterministic Unicode BM25 ranking.
This automatic path makes no inference or embedding requests and does not claim
semantic/vector ranking. Existing explicit Recall/vector interfaces remain intact.

The installed ACP resource contributes read-only inventory and capture through
its existing owner. It retains native profile identity, original project access,
process ownership and capture receipts. Capture uses `session/load`, denies
permission callbacks, supplies no client filesystem/terminal/MCP capability and
never creates or prompts a conversation. Unsupported or partial replay remains
incomplete. Foreground operations cancel and join the owned background read.
An unconfirmed native process cleanup remains unavailable; it is never guessed
away or relaunched as a continuation.

## Recovery, bounds and coverage

Each Berry pass handles eight original records per conversation. Projection
commits at most eight 2048-byte UTF-8 spans with its original position in one
State batch. Restart reuses covered positions; interrupted records resume from
their committed spans. Original History is not rewritten. Unchanged idle Berry
history writes no maintenance records and spends no inference.

Local indexing proceeds independently of native IO. The platform scans native
inventories every minute, reuses unchanged timestamps, and refreshes sources
without timestamps after five minutes. A session failure does not starve later
sessions. Inventory failures retry after thirty seconds. Native edits select a
new captured projection; only a complete inventory can establish removal.
Disabling a source immediately excludes its retained results. Existing captures
and superseded derived rows remain immutable History evidence.

Each search ranks at most 512 rows (4096 spans), returns at most sixteen hits and
32 KiB of result data, and provides a cursor for further rows. Ranking is relative
to this bounded search page. Index changes refuse a stale cursor; restart the
query rather than combine snapshots. Coverage includes unprocessed sources,
partial replay and failures. An empty result with incomplete coverage is not
proof that the archive lacks a conversation. Search verifies each returned text
and digest against the original value and exact UTF-8 extent.

The host owns automatic startup/shutdown; no maintenance schedule or autonomous
model agent is needed. Existing installations retain their exact packages and
grants. Normal reviewed platform/source delivery activates new capabilities
without silently upgrading accepted work.

Qualification: `evals/suites/history-recall.json` exercises automatic indexing,
search, original verification, navigation and continuation through the packaged
UI. `history-recall-live` separately exercises real Home against a controlled
earlier conversation. Neither journey invokes a publication or indexing routine.
