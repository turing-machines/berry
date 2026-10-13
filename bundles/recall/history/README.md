# Conversation recall

`berry/history-recall@1` connects existing conversation owners and Recall. It
does not create a project registry, another memory database, an automatic archive
crawler or a background model loop.

1. Discover an original Berry instance with `machine.execution.list`, or a native
   `source`/`agent`/`session` choice with `recent_sessions`.
2. `read_history` reads a permitted source without navigation or inference.
3. `publish_history` explicitly copies one page into a selected Recall corpus.
   Follow its cursor until null. `berry/retained-index@3` accepts the source metadata.
4. `search_history` searches that explicit corpus. Lexical mode is the default;
   semantic mode requires an already complete index and a granted embedding Tool.
5. `read_history` with `history` and `original: hit.metadata.source` verifies and
   rereads that exact original text span. It does not replay a native session.
6. `open_history` presents the original Berry instance or opens the exact native
   choice through its harness. The user continues in that conversation.

## Ownership and access

History retains Berry inputs, outputs and continuations. `machine.execution.read`
checks original conversation access on every request and returns bounded reference
pages or a selected record's original text. It cannot follow unrelated references.
Reading public agent activity alone does not grant conversation context.

The selected ACP resource owns native discovery, profile identity and capture.
Its separate `{source}.history` capability performs `session/load` with no new
session, prompt, MCP servers or client file/terminal callbacks. Computer validates
the original project directory, including separately reviewed project roots.
The resource retains immutable transcript chunks and a component State receipt
identifying the capture and native source. Captured-page reads require that
receipt and the current history grant. A publisher cannot forge a transcript to
read unrelated retained Content. A native reader that cannot replay history
reports unavailable; interruption retains partial evidence.

Recall owns current corpus membership, bounded lexical/vector retrieval and its
State comparison version. Passage metadata declares the source, role, environment,
project directory when supplied, value identity and UTF-8 extent. It is data,
not a grant or independent attestation. Search results cannot authorize reading
or opening an original conversation. Exact reads recheck the source owner.

Publication copies text into the corpus's read scope. Revoking original-source
access does not erase that deliberately published copy. Remove current membership
through ordinary Recall updates; immutable accepted History remains. Use separate
corpora when readers differ. No new inferred project hierarchy controls access.

## Bounds and coverage

Reads return at most eight 2048-byte spans. Original values are read in bounded
pages with a 1 MiB per-value allowance. Berry cursors freeze an observed message
prefix across continuations; the completed checkpoint refreshes later appends.
Native cursors retain one observed ACP replay; a fresh traversal captures again.
These are text projections of retained conversation records and native replay,
not raw protocol archives, tool-result archives or interpretations of media.
Progress, control records, native activity and whitespace-only spans are reported
as skipped. Native replay completeness describes that replay only.

Stable passage IDs make unchanged Berry prefixes and the same captured native
pages idempotent. A fresh native capture may change provenance even when its text
is unchanged; existing compatible vectors are retained. This is explicit
publication, not synchronization with native edits or deletions. Corpus capacity,
stale versions and incomplete semantic indexing refuse without fallback or
silent eviction. An uncertain write must be inspected rather than blindly retried.

The standard Assistant offers these four routines and a bounded lexical corpus.
Existing ACP and Recall releases retain their original descriptors and grants.
Updating existing installations and conversations uses ordinary reviewed package
and source updates; old publications do not acquire new authority.

Qualification: `evals/suites/history-recall.json`. The controlled packaged journey
includes discovery, publication, search, exact source verification, opening,
continuation and reopening. `history-recall-live` separately tests the shipped
Home model against a controlled earlier Berry conversation with a finite budget.
