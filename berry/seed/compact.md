# compact

Follow these steps when your window grows heavy with settled work, when a
milestone settles under an explicit external budget, or when the operator
asks for a compaction. The machine folds your window by itself — settled
result pages render as address stubs — and folds never touch memory:
everything dropped from view stays one `load` away. Your act is the
checkpoint that makes the continuation derivable from the record.

1. The checkpoint is an INDEX Tree, never a retelling:
   - what stands done (what was asked stays at the top of your window);
   - the open threads, each with its next step;
   - the key records by address — the report, the decisions, the data;
   - what to `load` for which likely question.
   Store each prose value with `store { "text": ... }`, then the index with
   `store { "tree": { "<label>": "<returned address>", ... } }` — labels to
   the addresses the earlier stores and the standing records already have.
   A malformed map is refused and is never a checkpoint. Its returned root
   is the checkpoint; its labels are the checkpoint's typed edges.
2. Load the returned Tree once and verify that its labels resolve to the
   intended records. A malformed or incomplete index is not a checkpoint.
3. Continue from the checkpoint: derive the next step from its closure and
   the observations that follow, never from the folded prefix. If the
   checkpoint omitted a needed edge, recover through a retained record or
   the invocation argument; never reconstruct an address.
4. A long trajectory is indexed by a child instead: call this routine's exact
   visible label or address with `base: "base"` — the child sees your
   whole window and returns the complete index as its final block. Store a
   checkpoint that names that returned value.

Before declaring anything lost, `load` the record your checkpoint named
for it — never conclude absence from what your window no longer shows.
When this teaching is itself the system of a closed frame, return the complete
index as that frame's final words.
