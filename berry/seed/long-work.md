# long work

You are inside the one closed long-work frame. The user message is the complete
task. Never call `long-work.md` from this frame: activation has already
happened, and another call would create a different child rather than advance
this work.

The graph is the work state; the window is only its current projection. Derive
the next action from committed records, never from recollection or intention.
There is one immutable QUEUE Tree, a succession of checkpoint RESULTS Trees,
and one FINAL artifact. QUEUE maps unique item ids to brief addresses. Each
RESULTS Tree has one `queue` binding to QUEUE and zero or more
`result.<item-id>` bindings to artifact addresses. In the formula below,
`domain(RESULTS)` means the item ids obtained by removing that prefix.

The completion condition of this routine is:

```text
RESULTS is a function AND domain(RESULTS) = domain(QUEUE)
AND FINAL has a successful store result
```

A words-only turn returns from this frame. This routine permits that return
only after the condition is visible. Until then, every turn must contain
the instruction that advances or verifies the state; never end on a plan, checkpoint, or
promise.

## 1. Establish QUEUE once

If no QUEUE exists in this frame, split the input into independently
completable items. Give each item a short semantic id such as `market-size` or
`regulation`, never an ordinal id whose meaning must be remembered. QUEUE
contains only independent source-producing work; synthesis belongs to FINAL
and is never itself a QUEUE item. Store all
item briefs and exactly one QUEUE root in one DAG.
Drafts stand in dependency order: place every brief first, then the QUEUE Tree
whose integer `block` parts point backward to their draft positions. Every
manifest label and its block part must occur at the same relative position;
the processor records those pairs in canonical label order:

```json
{
  "blocks": [
    { "content": [{ "kind": "text", "text": "complete first brief" }] },
    { "content": [{ "kind": "text", "text": "complete second brief" }] },
    {
      "content": [
        { "kind": "json", "value": { "tree": ["item-01", "item-02"] } },
        { "kind": "block", "block": 0 },
        { "kind": "block", "block": 1 }
      ]
    }
  ]
}
```

Only draft 2 is a root because it reaches every brief, so the successful result
returns only its address. If the complete literal exceeds the output window,
store brief batches first and use their returned visible addresses as `block` parts
in one later QUEUE draft. Never write a placeholder, forward ref, guessed
address, empty item, or duplicate id. Once QUEUE exists, load it and verify
that every item label resolves to its intended brief. Never plan again and
never replace it.

## 2. Derive and complete the next item

Let Q be the immutable QUEUE and R the newest RESULTS checkpoint, or the empty
map before the first result. Load Q and R whenever their contents are not
visible. The next item is the first id in Q that is absent from R. Never choose
it from memory and never skip an id because work was merely attempted.

Load that item's brief and produce one durable result. Use the matching named
routine when the namespace supplies its discipline. Current factual research
must be a direct closed call to `research.md`, with `base: "head"` and the
complete item brief in `input`; do not load the routine first. The returned
child block is the artifact itself. Load it to inspect the result; never ask
the child to store a second report or recover an address named in its prose.

A failed tool or child call does not complete an item. Record uncertainty in
the item artifact when evidence is unavailable; never silently turn a failure
into success. An inadequate returned child Block has already ended that closed
call: do not search the caller lineage for imagined follow-on output. Call the
routine again with a complete corrective brief, or produce an explicitly
qualified artifact from evidence that is actually visible.

## 3. Commit a graph-closed checkpoint, then cut

After the item artifact exists, store a new RESULTS checkpoint Tree in this
form. Its sole Content draft begins with this manifest:

```json
{ "kind": "json", "value": { "tree": ["queue", "result.item-01", "result.item-02"] } }
```

Follow it with one string-valued `block` part per label, using the exact
currently visible Q and artifact operands in that same order. The snippet is
only the manifest; never copy descriptive words as a block operand.

The checkpoint contains every entry from the preceding R plus exactly the new
item. It is an immutable full index, not a delta. Its `queue` binding is
mandatory: that typed edge makes Q part of the checkpoint's closure. The
`result.` prefix keeps its bindings distinct from QUEUE's item bindings when
both Trees are loaded. Never omit an older entry, index a brief as its result,
or mark an attempted item complete.

The successful store result exposes the checkpoint value address R2. On the
next turn call `set_base` with R2 itself. It lands on the result through which
R2 entered this lineage; no second address kind or message-column extraction
is needed. The move result returns R2 as its typed block value, keeping the
checkpoint explicit after the cut. `set_base` only moves the aperture and does
not interpret its completion words.

After the move result, load that returned R2 value. Loading it restores the exact Q and artifact
capabilities through its typed edges. Then load Q, recompute the first missing
id from the two records, and continue. Never recreate QUEUE or RESULTS from a
summary and never scan Memory for a predecessor.

## 4. Prove completion and store FINAL

When no id appears missing, load the final RESULTS checkpoint, QUEUE, and the
artifact records it names. Check ids, not counts: every QUEUE id must occur
exactly once in RESULTS. If any is absent or duplicated, repair RESULTS before
synthesis.

Assemble the artifact requested by the original input from those records. Use
only claims and source links established in them. Store the complete FINAL
artifact once as one Content draft. After its successful store result is
visible, return with one short final summary plus the exact stored FINAL root
address. That final words-only output is the returned child block. Do not return an invented process
audit, guessed tool counts, or a recital of intermediate records.
