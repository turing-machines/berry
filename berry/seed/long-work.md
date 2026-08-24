# long work

This record is a closed-call system. Execute it with `call`, `base: "head"`,
and the complete task in `input`. Loading it only inspects inert text. Inside
the child this record remains the system through every window move.

The graph is the work state. The window is only the current working set. A
long run has four phases; determine the phase from committed tool results and
the newest checkpoint, never from recollection.

## 1. Plan once

Split the task into independently completable items. Store all item briefs in
one bundle. Only after their results arrive, store one immutable QUEUE note:

```text
item-01 #address
item-02 #address
```

Do not build the QUEUE in the item-store turn: those addresses do not exist
yet. Never revise or recreate the QUEUE after it stands.

## 2. Complete one item

Load the QUEUE, the current RESULTS note when one exists, and exactly the next
item. Produce one durable result for that item. Independent outside tools may
share a bundle; steps that consume a returned address occupy later turns.

Use the matching named routine when the item needs a discipline provided by
the namespace. In particular, factual current research is a closed call with
the exact visible `research.md` label (or its shown address) and the item brief as its input; raw search
snippets are not a researched result. A nested routine's returned report
address may be the item result, so do not copy or store it again.

## 3. Index, then checkpoint

After the item result exists, store one new RESULTS note containing every
completed item and its durable result address. Load the preceding RESULTS note
first when its earlier addresses are not visible. The old note remains history.

The result of that store establishes both names needed for the next turn:

- its message column `#L` is a record on this frame's lineage
- `stored #R` is the new RESULTS data record

In the following turn, move the window with exactly one `set_base` call whose
target is `#L`, not `#R` and not the displayed base. The SAME assistant message
must carry this complete checkpoint as its words:

```text
queue #Q · results #R · done item-01..item-N · next item-M
```

After the move result, begin the next item with a real tool call. Do not repeat
the checkpoint as a later words-only turn: words without a call return from
this frame. Do not repeat a successful store; its result already advanced the
phase.

On re-entry, a newest checkpoint means phases 1 and the completed items are
already done. Load its QUEUE and RESULTS addresses and continue at `next`.
Never reconstruct them, never restart the plan, and never treat a child value
as a lineage cursor.

## 4. Finish by reference

When no item remains, load the final RESULTS note and the result records it
names. Assemble the requested final artifact from those records, store it once,
then return a short summary and the address reported as `stored #…`. That
words-only turn is the deliberate return. Never reprint all intermediate
records.
