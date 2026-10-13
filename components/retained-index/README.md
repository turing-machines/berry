# Berry Retained Index

Optional `berry/retained-index@3` supplies one `RetrievalResource` over an explicit
bounded corpus. It uses existing machine Content and component-scoped State;
there is no extra database, background worker or model connection.

```yaml
packages:
  - package: berry/retained-index@3
    id: index
    config:
      corpus: notes
```

The package supplies `index.inspect`, `index.page`, `index.update` and
`index.search`. Each needs its own ordinary grant. Installation does not expose
machine History or enable agents automatically. Normal component management
shows the concrete name, description and corpus setting; removing the selection
removes access while preserving accepted content and execution history.

Version 3 additionally accepts bounded caller-declared `metadata` on passages
(4096 UTF-8 bytes). Metadata changes retain compatible vectors when text is
unchanged; pages and results count metadata toward their byte allowance. Metadata
never grants original-source access. The retained version 2 package preserves
its original update definition and descriptor until an explicit update. Corpus
identity and accepted Content/State remain unchanged. See the ordinary
[conversation publication library](../../bundles/recall/history/README.md).

Populate via `index.update` with the exact version returned by `index.inspect`:

```json
{"version": 0, "upsert": [{"passage": {"id": "meeting-1", "text": "The release is scheduled for Friday.", "origin": "Explicit meeting note"}}]}
```

Version zero is valid only for an uninitialized corpus. An update merges at most
64 combined upserts and removals; omitted passages remain. `remove: ["meeting-1"]`
removes current membership without erasing immutable History. Stale versions
refuse, and an uncertain publication is never automatically retried. Candidate
sources and vectors become selected together through one existing State CAS.

`inspect` returns the selected root, version, passage/indexed/missing counts,
space and limits. `page` accepts that exact version and an optional `after`
ordinal. Continue with the returned `next` until null; a concurrent update refuses
instead of mixing snapshots. Pages contain original text, source addresses,
canonical text hashes and indexing flags. They never expose vectors or arbitrary
historical roots. The supplier verifies retained source addresses and vector
records before returning their observations.

The resource keeps one disposable validated snapshot in memory to avoid decoding
all retained vectors on every view poll. Every request still reads current State
and checks its exact version/root and caller lifetime; a changed selection reloads
the original immutable values. No pending load or caller cancellation is shared.
This cache neither accepts mutations nor stores model results independently.

Origin is a caller label, never a URL or file access grant. Optional `provenance`
declares document/revision identifiers and an original UTF-8 byte span matching
the supplied text. It is not attestation that a reader accessed that document.
Original source-reading evidence belongs to its admitted Control calls. Publishing
copies text into this corpus's read scope; revoking external source access does
not remove that copy. Failed or partial source reads never imply deletion.

For semantic retrieval supply already computed vectors, the exact embedding
space, dimensions and normalization in the update, or use
[`index_semantic`](../../bundles/recall/indexing/index_semantic.md). That composition calls
an independently installed embedding provider through Control/Usage. The index
never computes embeddings, selects providers or repeats uncertain inference.

An omitted vector is reused only when passage text and the selected space remain
exactly unchanged. Changed or new text becomes unindexed. Lexical retrieval can
read that corpus; semantic retrieval refuses until every passage is indexed.
Changing an existing space requires explicit `space` and `resetSpace: true`,
which discard incompatible current vectors. It does not dispatch inference.

The current profile supports up to 1,024 passages, 8 KiB each, 8 MiB total text and
4,096 dimensions, subject to a separate 1,048,576 vector-scalar allowance.
Selecting a space requires passage count times dimensions to fit that allowance,
even before all vectors exist. Pages expose at most 64 passages and 32 KiB of
text; search exposes at most 16 passages and 32 KiB. These are finite corpus
bounds, not a claim of unlimited indexing or approximate nearest-neighbor scale.
Lexical BM25 and exact cosine are explicit search modes.
Replies contain complete supplied passages, source addresses, UTF-8 extents,
the selected corpus version and omitted candidate count. Ranking is not truth
or a relevance guarantee. See [Recall](../../docs/RECALL.md) for ownership,
research, access, recovery and evidence limits.

The component contributes a `retrieval-v2` view titled `Recall: <corpus>` and the
authenticated HostChannel. `RetainedIndexResource.channelName` derives its bounded
opaque `recall-<digest>` route from the installation ID; the declared view and
live channel use that same recipe, including for mixed-case, dotted or long IDs.
The route is presentation transport, not the resource's execution identity.
Human administration uses
the same resource methods and State CAS as agent operations; it supplies no
embedding dispatch or additional agent grant. Channel `read` returns `inspect`;
`send` accepts flattened `page`, `update` or `search` actions. Up to four active
observers poll serially at one-second intervals and publish changed versions.
Component withdrawal closes reads, commands and waiting observers.

There is one snapshot reader, for retained source and vector references. Obsolete
inline-vector snapshots are refused; reading, activation and updates cannot
convert their selected content. Original State selections and History bytes stay
retained. Unsupported operation identities are not aliased or automatically rebound.
