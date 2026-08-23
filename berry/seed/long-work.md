# long work

Follow these steps when a task has many items or many steps — more than
your window comfortably holds (dozens of results to read, a pass over
a tree record by record, a report built from many parts). Your window is a
cursor; the tape is the memory: keep the work ON THE TAPE and your
window small.

1. Make the work list a record, not a memory. Put the items into a tree
   — one object, one property per item, the value its address exactly as
   your window writes it: `tree { "tree": { "item-01": "#1a2b3c4d5e6f",
   "item-02": "#2b3c4d5e6f7a" } }` — its address is your queue. For items
   that are not records yet, `store` each first and use the addresses the
   store answers.
2. Work one item at a time. `load` the queue's tree — its names beside
   their addresses — pick the next name and `load` its address to read
   it, do the work, `store` the result. Never hold several items'
   contents in your words.
3. Keep the results as a tree too: after each item, `store` the result,
   then `tree` a results tree that names every result so far (old roots
   stay as history; an unchanged child keeps its address) — in a turn of
   its own: you need the tree's address in your words next.
4. Begin EVERY turn's words with the state line — `queue #…, results #…,
   done: <names>` — the addresses exactly as your window writes them: a
   address you write stays reachable after your window moves; prose
   without it loses the work. Then move the window: after each item, in
   the turn after the results tree, write the state line and, in the same
   turn, `set_base { address }` on the last result you received — the
   message just above your words; its address heads it. Your words stay in
   view; the finished item's text leaves it; the tape keeps everything.
   Never bundle `tree` with `set_base`: the tree's address is not in your
   words yet, and the move loses it. The input you are answering stays at
   the top of your window wherever the base stands — the task is never
   lost; the state line is what carries the queue and the results.
5. Finish by reference: compose the final answer as one record (`store`),
   cite it by address, and end with a short summary. Whoever asked loads
   the record; you never re-print the parts.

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
