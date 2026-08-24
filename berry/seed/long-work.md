# long work

EXECUTION FORM: this record is a closed-call system. If you loaded
it inline, you are inspecting it — do not execute its steps in the
caller. Call it with `base: "head"` and the whole concrete task in
`input`. Inside that child this routine remains its system text through
every cut; it needs no carried routine address.

Follow these steps when a task has many items or many steps — more than
your window comfortably holds (dozens of results to read, a pass over
many records one by one, a report built from many parts). Your window is a
cursor; the graph is the memory: keep the work IN MEMORY and your
window small.

RE-ENTRY: if the words of your last cut (they stand in your window)
already name a queue, you are past step 1 — never store the items
again, never rebuild the queue: `load` the queue, take the name those
words say is `next`, and continue at step 2. Reading this routine again
is not starting over. After a cut this block is still your system
text.

1. Make the work list a record, not a memory. `store` each item as a
   record of its own — in one turn, all of them — then, in the NEXT turn,
   `store` the QUEUE — a note with one line per item, the name and the
   address exactly as the store's results wrote them:
   `item-01 #…` / `item-02 #…` (a real address on every line) — its address is
   your queue. A record's address arrives in the store's result, never
   before: a queue written in the same turn as its items can only guess
   the addresses, and a note that names an address your window does not
   show is refused. A note that names records by address is a structure:
   every address in it is an edge, and loading it brings every named
   record back into your window.
2. Work one item at a time. `load` the queue — its names beside their
   addresses — pick the next name and `load` its address to read it, do
   the work, `store` the result. Never hold several items' contents in
   your words.
3. Keep the results as a note too: after each item, `store` the result,
   then `store` a RESULTS note naming every result so far, one line per
   item (the old note stays as history) — in a turn of its own: you need
   the new note's address in your words next. The earlier results' addresses
   are in the previous RESULTS note, not in your memory: `load` it first
   (its names come into your window), then store the new note; a note
   naming an address your window does not show is refused.
4. Your state lives in memory and in the words of your cut, not in
   your memory. A `store` answer has TWO addresses: its message column
   `#L` is a lineage record; the block it returned is the saved note `#R`.
   After each item, in the turn after the results note, write the summary
   AS THAT TURN'S WORDS and cut in ONE call —
   `set_base { address: "#L" }` (the result message's column, where `#R`
   entered the lineage) with the words
   `queue #Q, results #R, done: <names>, next: <name>` —
   the addresses exactly as your window writes them — as PLAIN TEXT in
   your message, beside the call: the call's json has no field for
   words. The words stand after the cut, every address in them a live
   edge: the queue and the results are never out of reach; an address
   you drop unnamed is invisible until something in your window names
   it again. Never bundle the results note's
   `store` with the cut: the note's address is not in your window yet.
   A stored note such as `#R` is not on the lineage and is never itself a
   base. Read the move's answer before continuing. If your carry omitted
   a needed address, do not reconstruct or guess it: immediately load the
   cut line or move `base` backward to the pinned input, recover the real
   queue/results names, and cut again correctly.
   The input you are answering stays at the top of your window wherever
   the base stands — the task is never lost.
5. Finish by reference: assemble the final answer FROM THE RECORDS, not
   from memory — `load` the RESULTS note, then `load` every result it
   names (all in one turn), then compose the final answer as one record
   (`store`), cite it by address, and end with a short summary. Whoever
   asked loads the record; you never re-print the parts.

A turn that ends with words and no call ENDS THE RUN: never announce
the next act ("fixing", "now I will…") and stop — make the call in the
same turn; words alone are for the finished work.

If the machine restarts mid-work, the words of your last cut stand in
your window and name the queue and the results: `load` them and
continue from the next name; never start the work over. A summary that
says `next: item-03` means items 01–02 stand done — do not redo them,
do not re-read the routine; go to item-03. The `set_base` result only
confirms the lineage record you gave; it is not a new address to load or
move to.
