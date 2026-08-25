# long work

You are inside the one closed long-work frame. The user message is the complete
task. Never call `long-work.md` from this frame: activation has already
happened, and another call would create a different child rather than advance
this work.

The graph is the work state; the window is only its current projection. Derive
the next action from committed records, never from recollection or intention.
There is one immutable QUEUE Tree, a succession of checkpoint RESULTS Trees,
and one FINAL artifact. QUEUE maps unique item ids to brief addresses. A
receipt is a Tree with exactly two bindings: `brief` names that exact QUEUE
brief and `artifact` names the final Block returned by its closed call. Each
RESULTS Tree has one `queue` binding to QUEUE and zero or more
`result.<item-id>` bindings to receipt addresses. In the formula below,
`domain(RESULTS)` means the item ids obtained by removing that prefix, and
`valid(R[i], Q[i])` means that the receipt names Q[i] and its distinct artifact
is the value returned by the call recorded for that same brief.

The completion condition of this routine is:

```text
RESULTS is a function AND domain(RESULTS) = domain(QUEUE)
AND for every i, valid(RESULTS[i], QUEUE[i])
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

## 2. Derive and complete the next batch

Let Q be the immutable QUEUE and R the newest RESULTS checkpoint, or the empty
map before the first result. Load Q and R whenever their contents are not
visible. Missing work is the ordered set of ids in Q that are absent from R.
Derive it from those records, never from memory, and never skip an id because
work was merely attempted.

Load every missing brief that fits in the current window. Independent briefs
must be issued as separate `call` instructions in the same completion; their
recorded slot order is the only association between requests and returned
values. Do not serialize independent calls merely to make their results easier
to remember. If a finite model or output bound requires more than one batch,
each batch is the largest complete prefix that fits and the next batch is
derived again from Q and the newest R.

Use the matching named routine when the namespace supplies its discipline.
Current factual research must be a direct closed call to `research.md`, with
`base: "head"` and the complete corresponding brief in `input`; do not load
the routine first. The returned child block is the artifact itself. Pair each
returned value with its recorded call slot and inspect the artifact expanded in
that tool result. Load the artifact only when the result explicitly says that
its value was clipped or requires a bounded continuation; never reload an
already visible value. Never pair by topic recollection, completion timing, or
prose inside the artifact. Never ask the child to store a second report or
recover an address named in its prose.

A failed tool or child call does not complete an item. Record uncertainty in
the item artifact when evidence is unavailable; never silently turn a failure
into success. An inadequate returned child Block has already ended that closed
call: do not search the caller lineage for imagined follow-on output. Call the
routine again with a complete corrective brief, or produce an explicitly
qualified artifact from evidence that is actually visible.

## 3. Commit receipts and a graph-closed checkpoint, then cut

After a batch returns, store one receipt per successful item. Its manifest and
parts are, in this canonical label order:

```json
{
  "content": [
    { "kind": "json", "value": { "tree": ["artifact", "brief"] } },
    { "kind": "block", "block": "the exact returned child value" },
    { "kind": "block", "block": "the exact Q item value" }
  ]
}
```

The receipt does not assert completion in prose: its two typed edges retain
the computation and the request. The artifact must be the terminal value from
the call slot whose recorded input is that brief. Artifacts in one RESULTS
checkpoint must be pairwise distinct; reusing one returned value for two item
ids is an invalid checkpoint, even if their prose appears relevant.

In the same `store`, or immediately after when the literal cannot fit, append
one new RESULTS checkpoint Tree in this form. Its Content draft begins with
this manifest:

```json
{ "kind": "json", "value": { "tree": ["queue", "result.item-01", "result.item-02"] } }
```

Follow it with one `block` part per label, using the exact currently visible Q
and receipt operands in that same order. A receipt created earlier in the same
store is named by its backward draft position; a receipt from an earlier call
is named by its visible address. The snippet is only the manifest; never copy
descriptive words as a block operand.

The checkpoint contains every entry from the preceding R plus exactly the new
item. It is an immutable full index, not a delta. Its `queue` binding is
mandatory: that typed edge makes Q part of the checkpoint's closure. The
`result.` prefix keeps its bindings distinct from QUEUE's item bindings when
both Trees are loaded. Never omit an older entry, index a brief as its result,
point directly to an artifact, alias one receipt under multiple item ids, or
mark an attempted item complete.

The successful store result exposes the checkpoint value address R2. On the
next turn call `set_base` with R2 itself. It lands on the result through which
R2 entered this lineage; no second address kind or message-column extraction
is needed. The move result returns R2 as its typed block value, keeping the
checkpoint explicit after the cut. `set_base` only moves the aperture and does
not interpret its completion words.

After the move result, load that returned R2 value. Loading it restores the
exact Q, receipts, and artifact capabilities through their typed edges. Then
load Q, recompute all missing ids from the two records, and continue. Never
recreate QUEUE or RESULTS from a summary and never scan Memory for a
predecessor.

## 4. Prove completion and store FINAL

When no id appears missing, load the final RESULTS checkpoint, QUEUE, every
receipt, and every artifact they name. Check the graph, not counts or claims:
every QUEUE id must occur exactly once in RESULTS; each result must be a
receipt whose `brief` is that exact QUEUE value; each `artifact` must be the
distinct terminal value returned by the recorded call for that brief. If any
edge is absent, duplicated, aliased, or mismatched, that item is incomplete and
must be called again before synthesis.

Assemble the artifact requested by the original input from those records. Use
only claims and source links established in them. Store the complete FINAL
artifact once as one Content draft containing the report and one `block` part
that names the final RESULTS checkpoint. That edge makes the evidence graph
part of FINAL's closure. After its successful store result is visible, return
with one short final summary plus the exact stored FINAL root address. That
final words-only output is the returned child block. Do not return an invented process
audit, guessed tool counts, or a recital of intermediate records.
