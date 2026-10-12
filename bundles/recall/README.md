# Recall libraries

Ordinary native libraries connect independently supplied retrieval and embedding
operations. Each manifest owns a separate permission closure:

| Package | Exports | External dependencies |
| --- | --- | --- |
| `berry/recall@2` | `recall` | `index.inspect`, `index.search` |
| `berry/recall-semantic@2` | `recall_semantic` | Those readers and `vectors-embedding` |
| `berry/index-semantic@2` | `index_semantic` | `index.inspect`, `index.page`, `index.update`, `vectors-embedding` |
| `berry/publish-recall@1` | `publish_document`, `forget_document` | `index.inspect`, `index.page`, `index.update` |
| `berry/recall-file@1` | `publish_file` | Publication dependencies and `computer.read_text` |
| `berry/recall-result@1` | `publish_result` | Publication dependencies and `machine.context.read` |

Manifest `requires` declares authored names for compilation; it grants nothing.
At preparation, map names to installed bindings, e.g. `index.search: notes.search`
and `vectors-embedding: localvectors-embedding`. The preparation captures actual
Targets and permissions. Empty mappings preserve predecessor identity; unavailable
accepted bindings never fall back to a newer same-name implementation.

Install through All agents → Install a bundle, select connections and review
access. A corpus component contributes a Tools view: current counts, word search,
bounded pages and explicit removal. Its finite-operation form invokes installed
prepared libraries through the ordinary execution API. Merely displaying a view
or restoring a pending request never starts fresh inference.

Publish an explicitly selected document with stable `document`, `revision` and
original `text`. Input is bounded to 65,536 UTF-8 bytes and deterministic
2,048-byte chunks without splitting code points. A whitespace-only segment is
refused rather than discarded. All changes must fit one atomic resource update.
Unchanged text retains its vector in the same space; changed text becomes
unindexed. Publication exports a copy into the corpus read scope. Removal keeps
original History and external files.

`publish_file` requires complete, same-version original reader pages.
`publish_result` selects a string from its caller's frozen scope using
`$.parent.calls[index].output...` or `$.parent.input...`. Control retains actual
reader provenance. Neither path ingests previews or scans arbitrary History.

Indexing requires the descriptor's exact `space`, `dimensions` and `normalization`.
The indexer pages missing vectors, calls one finite document embedding per missing
passage and publishes each result under the returned State version. Unchanged
reindexing calls no model. Changing an existing space requires an explicit resource
update with `resetSpace: true`. Semantic search refuses missing vectors; word
search remains independent. Search input: `{"query":"release date","limit":4}`.

Inference goes through Control and Usage. Conflict or uncertainty stops without
retry; accepted vectors and charges remain. Task limits bound large indexing
runs. A later explicit invocation continues missing work, but cannot prove an
unknown provider operation had no effect.

Results contain original text, retained source addresses and text hashes. Source
labels are publisher declarations, not authority. Similarity is not confidence;
unrelated queries can return candidates. Optional `berry/recall-assistant@1`
defines explicit source policy. Existing Assistant grants and defaults are unchanged.
