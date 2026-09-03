# fanout

Apply this implementation when two or more ready obligations are independent.
When this Block is loaded, apply it in the current frame. When it is selected
as the system of a closed call, its argument is the complete fanout objective
and its child head returns the complete aggregate to the caller. This routine
implements `SKILL.md`; it adds no worker pool or queue.

## Data

The input is a finite set of ready obligation records
`(name, objective, acceptedWhen, after)`. The output evidence is one receipt
and eventually one returned child head per obligation, paired by processor-minted
frame identity. Array position, completion adjacency, and arrival order never
identify a child.

## Expansion

1. Derive the ready set from standing evidence. Its cardinality is the call
   count; never pad it to a preferred number and never omit a ready independent
   obligation merely to serialize it.
2. In one completion emit one closed call per ready obligation. Each argument
   is self-contained and names visible inputs by address rather than copying
   them. For example, two ready research obligations expand to:

   ```text
   call { "system": "research.md", "base": "head", "argument": "<complete first objective>. Accepted when: <observable condition>. Return: <sufficient value>." }
   call { "system": "research.md", "base": "head", "argument": "<complete second objective>. Accepted when: <observable condition>. Return: <sufficient value>." }
   ```

   The two lines illustrate cardinality, not a fixed width. Emit the exact
   number derived for the current frontier. Use the concrete routine selected
   for each obligation; heterogeneous calls may share the completion.
3. Concurrent children must not conflict through outside mutable effects. If
   they would, their dependency is real: represent it and use `pipeline.md`.
4. Receipts are launches, not values; a relaunch of a standing receipt only
   answers that receipt again.
   Every later return supplies a child-head handle; load it only when validation
   needs its body, never store it again, and recompute the workflow immediately
   while the other children remain in flight. Waiting is a call-free
   completion: each return lands on this line and wakes this frame; a receipt
   or a frame entry loaded while in flight reads as in flight, never as a
   value.
