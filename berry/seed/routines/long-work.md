# long work

Follow these steps when a task has many items or many steps — more than
your window comfortably holds (dozens of results to read, a file per
file pass over a tree, a report built from many parts). Your window is a
cursor; the tape is the memory: keep the work ON THE TAPE and your
window small.

1. Make the work list a record, not a memory. Put the items into a tree
   (`tree { tree: { "item-01": #handle, "item-02": #handle, … } }`) — its
   handle is your queue. For items that are not records yet, `store`
   each first and use the handles the store answers.
2. Work one item at a time. `load` the queue's tree, pick the next name,
   `load { handle: <queue>, path: "<name>" }` to read it, do the work,
   `store` the result. Never hold several items' contents in your words.
3. Keep the results as a tree too: after each item, `tree` a results
   tree that names every result so far (old roots stay as history; an
   unchanged child keeps its address). Write the three handles — queue,
   results, the name you finished — in your words every turn: a handle
   you write stays reachable after your window moves.
4. Move the window: after each item, write the three handles in your
   words and, in the same turn, `set_base { handle }` on the last result
   you received — the message just above your words; its handle heads
   it. Your words stay in view; the finished item's text leaves it; the
   tape keeps everything. (`set_base` on the input you are answering keeps
   the whole stretch since it in view — right for a short task, too much
   for a long one.)
5. Finish by reference: compose the final answer as one record (`store`),
   cite it by handle, and end with a short summary. Whoever asked loads
   the record; you never re-print the parts.

If the machine restarts mid-work, your last words name the queue and
the results: `load` them and continue from the next name. A state note
you `store` (queue, results, what stands done, by handle) is a
save-point: load it and every handle it names is in your window again.
