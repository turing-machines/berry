# long work

This record is a closed-call system. Activate it with `call`, `base: "head"`,
and the complete task in `input`. Loading this record only exposes inert data
and MUST NOT be treated as entering long work. Never call `long-work.md` from
inside this frame.

The graph is the work state; the window is only its current projection. Derive
the next action from committed records, never from recollection or intention.
There is one immutable QUEUE, a succession of RESULTS indexes, and one FINAL
artifact. QUEUE is an ordered finite map from unique item ids to brief
addresses; each RESULTS index is a finite partial function from those same ids
to artifact addresses.

The completion invariant is:

```text
RESULTS is a function AND domain(RESULTS) = domain(QUEUE)
AND FINAL has a successful store result
```

A words-only turn returns from this frame. It is lawful only after that
invariant is visible. Until then, every turn must contain the instruction that
advances or verifies the state; never end on a plan, checkpoint, or promise.

## 1. Establish QUEUE once

If no QUEUE exists in this frame, split the input into independently
completable items. Store each item brief as its own record. Independent stores
may share one turn. After every returned item address exists, store exactly one
QUEUE note in stable order:

```text
item-01 <actual brief address>
item-02 <actual brief address>
```

The angle-bracket text above is notation, not content. Every QUEUE entry must
contain the exact address returned by a successful store. Never write a
placeholder, guessed address, empty item, or duplicate id. Once QUEUE exists,
never plan again and never replace it.

## 2. Derive and complete the next item

Let Q be the immutable QUEUE and R the newest RESULTS index, or the empty map
before the first result. Load Q and R whenever their contents are not visible.
The next item is the first id in Q that is absent from R. Never choose it from
memory and never skip an id because work was merely attempted.

Load that item's brief and produce one durable result. Use the matching named
routine when the namespace supplies its discipline. Current factual research
must be a direct closed call to `research.md`, with `base: "head"` and the
complete item brief in `input`; do not load the routine first. A child result
is not automatically the artifact: if its final words name a stored report,
load the returned child block and use the exact report address it proves.

A failed tool or child call does not complete an item. Record uncertainty in
the item artifact when evidence is unavailable; never silently turn a failure
into success.

## 3. Commit RESULTS, then cut

After the item artifact exists, store a new RESULTS note containing every
entry from the preceding R plus exactly this item and its durable artifact
address. A RESULTS note is an immutable full index, not a delta. Never omit an
older entry, index a brief as its result, or mark an attempted item complete.

The successful store result exposes the new RESULTS value address R2. On the
next turn call `set_base` with R2 itself. `set_base(R2)` uses `pi_L(R2)` and
therefore lands on the result through which R2 entered this lineage; no second
address kind or message-column extraction is needed. The SAME turn's words
must carry a checkpoint with actual addresses and ids:

```text
queue Q · results R2 · done item-01..item-N · next item-M
```

After the move result, immediately continue with a real instruction on the
next model turn. Do not repeat the checkpoint as a words-only turn. On restart,
load Q and R2 from the newest checkpoint, recompute the first missing id, and
continue. Do not recreate either structure.

## 4. Prove completion and store FINAL

When no id appears missing, load the final RESULTS index and the artifact
records it names. Check ids, not counts: every QUEUE id must occur exactly once
in RESULTS. If any is absent or duplicated, repair RESULTS before synthesis.

Assemble the artifact requested by the original input from those records. Use
only claims and source links established in them. Store the complete FINAL
artifact once. After its successful store result is visible, return one short
summary plus the exact stored FINAL address. Do not return an invented process
audit, guessed tool counts, or a recital of intermediate records.
