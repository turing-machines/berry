# Recall libraries

Ordinary native libraries connect independently supplied retrieval and embedding
operations. Each manifest owns a separate permission closure:

| Package | Exports | External dependencies |
| --- | --- | --- |
| `berry.recall@1` | `recall` | `index_inspect`, `index_search` |
| `berry.recall-semantic@1` | `recall_semantic` | Those readers and `embedding` |
| `berry.index-semantic@1` | `index_semantic` | `index_inspect`, `index_page`, `index_update`, `embedding` |
| `berry.publish-recall@1` | `publish_document`, `forget_document` | `index_inspect`, `index_page`, `index_update` |
| `berry.recall-file@1` | `publish_file` | Publication dependencies and `files_read_text` |

The manifests declare the operations each package needs. The two search routines forward the selected search operation's value and terminal status directly to the caller. Publication and indexing routines return the operation receipt they observed. `publish_file` takes a
workspace path and document ID. A persistent host selects the corpus
from the owner of the admitted session.

Publish an explicitly selected document with stable `document`, `revision` and
original `text`. Input is bounded to 65,536 UTF-8 bytes and deterministic
2,048-byte chunks without splitting code points. A whitespace-only segment is
refused rather than discarded. All changes must fit one atomic resource update.
Unchanged text retains its vector in the same space; changed text becomes
unindexed. Publication exports a copy into the corpus read scope. Removal keeps
original History and external files.

`publish_file` requires complete, same-version original reader pages.

Indexing requires the descriptor's exact `space`, `dimensions` and `normalization`.
The indexer pages missing vectors, calls one finite document embedding per missing
passage and publishes each result under the returned State version. Unchanged
reindexing calls no model. Changing an existing space requires an explicit resource
update with `resetSpace: true`. Semantic search refuses missing vectors; word
search remains independent. Search input: `{"query":"release date","limit":4}`.
