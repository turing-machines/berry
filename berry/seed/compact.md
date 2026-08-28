# compact

Follow these steps when your window grows heavy with settled work, when a
milestone settles under an explicit external budget, or when the operator
asks for a compaction. Compaction folds your window,
never memory: everything dropped from view stays one `load` away.

1. The checkpoint is an INDEX Tree, never a retelling:
   - what stands done (what was asked stays at the top of your window);
   - the open threads, each with its next step;
   - the key records by address — the report, the decisions, the data;
   - what to `load` for which likely question.
   Store prose values and their canonical Tree in one ordered `store` DAG:
   place each prose draft first, then make the final Tree draft point backward
   with integer `block` positions and to already-visible records with string
   `block` operands. Its manifest is exactly
   `{ "kind": "json", "value": { "tree": ["label", ...] } }`, never a nested
   `item` object. The manifest and its matching block parts belong to the same
   content vector and share pair order; the processor canonicalizes that order.
   The `tree` key is reserved for this first-part declaration:
   malformed forms fail and are never checkpoints. Its returned root is the checkpoint; its parts are the
   checkpoint's typed edges.
2. Load the returned Tree once and verify that its labels resolve to the
   intended records. A malformed or incomplete index is not a checkpoint.
3. On the NEXT turn call `set_base` with the exact checkpoint address. The
   processor projects it to the result through which it entered this lineage;
   it does not interpret the completion words and returns the checkpoint as a
   typed block value. After the move, `load` that returned value and derive the continuation from it. If the checkpoint omitted
   a needed edge, recover through a retained record or the invocation argument; never
   reconstruct an address.
4. A long trajectory is folded by a child instead: call this routine's exact
   visible label or address with `base: "base"` — the child sees your
   whole window and returns the complete index as its final block. Store a
   checkpoint that names that returned value, then cut as in step 3.
5. A deliberate clean slate needs no checkpoint; move directly to the chosen
   visible address.

Before declaring anything lost, `load` the record your checkpoint named
for it — never conclude absence from what your window no longer shows.
When this teaching is itself the system of a closed frame, return the complete
index as that frame's final words.
