# long work

Follow these steps when a task has many items or many steps — more than
your window comfortably holds (dozens of results to read, a pass over
many records one by one, a report built from many parts). Your window is a
cursor; the tape is the memory: keep the work ON THE TAPE and your
window small.

1. Make the work list a record, not a memory. `store` each item as a
   record of its own — in one turn, all of them — then, in the NEXT turn,
   `store` the QUEUE — a note with one line per item, the name and the
   address exactly as the store's results wrote them:
   `item-01 #1a2b3c4d5e6f` / `item-02 #2b3c4d5e6f7a` — its address is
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
4. Begin EVERY turn's words with the state line — `queue #…, results #…,
   done: <names>` — the addresses exactly as your window writes them: an
   address you write stays reachable after your window moves; prose
   without it loses the work. Then move the window: after each item, in
   the turn after the results note, write the state line and, in the same
   turn, `set_base { address }` on the last result you received — the
   message just above your words; its address heads it. Your words stay in
   view; the finished item's text leaves it; the tape keeps everything.
   Never bundle the results note's `store` with `set_base`: the note's
   address is not in your words yet, and the move loses it. The input you are answering stays at
   the top of your window wherever the base stands — the task is never
   lost; the state line is what carries the queue and the results.
5. Finish by reference: assemble the final answer FROM THE RECORDS, not
   from memory — `load` the RESULTS note, then `load` every result it
   names (all in one turn), then compose the final answer as one record
   (`store`), cite it by address, and end with a short summary. Whoever
   asked loads the record; you never re-print the parts.

A turn that ends with words and no call ENDS THE RUN: never announce
the next act ("fixing", "now I will…") and stop — make the call in the
same turn; words alone are for the finished work.

If the machine restarts mid-work, your last words name the queue and the
results: `load` them and continue from the next name. If your window
shows the task but no state line — a move made without one — your state
is on the tape, not lost: `load` the address the `base set` line names
and the records it shows, find the queue and the results, and continue
from the next name; never start the work over. A state note you `store`
(queue, results, what stands done, by address) is a save-point: load it
and every address it names is in your window again.
