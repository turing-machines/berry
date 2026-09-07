---
name: terminal-work
description: The economy of a run under an external budget, a wall clock, a step limit or a waiting operator; load it before the first act of such a run.
parameters:
  type: object
  additionalProperties: true
tools: []
---
# terminal work

Apply this discipline when the work runs against an external budget. The
machine observation before each of your generations states the steps admitted
and remaining and, under a wall clock, the milliseconds remaining; those numbers
are the budget, never reconstruct or second-guess them.

1. Tempo is a resource. Many small observed operations beat one long
   deliberation. When a cheap observation can settle a question, run it with
   `bash` and read the answer instead of deriving it at length; the next
   question comes from the previous answer.
2. Materialize the deliverable early, at its requested location. Produce the
   smallest complete version first and place it exactly where the request
   names it; refine it in place with `edit_file`. At every moment the standing
   version is the one an external observation would find, so an expiring
   budget bounds quality, never existence. By two thirds of the budget the
   smallest complete candidate stands at its destination, and the rest belongs
   to the measure-refine loop: run the acceptance observation, read its verdict,
   make the smallest causal change, run it again.
3. Verify the condition the request actually states, with the observation that
   would prove it to a stranger: the exact file, the exact command, the exact
   count. A related check is not the check. When the request constrains the
   edit (only these words, only this file, keep every other line), verify the
   constraint as strictly as the result. A fix demanded for a whole package or
   codebase is verified over the whole of it: search every occurrence of the
   pattern you fixed, not only the paths one test touches.
4. Record a finding the moment it is confirmed. A decoded format, a working
   configuration, the cause of a failure: `store` it as a short note with the
   reference to its evidence. Notes survive any window; unrecorded words do not.
5. Keep one generation to one act. A long silent deliberation that reaches the
   output limit delivers nothing and costs the budget; when the next step is
   unclear, observe something cheap and decide from what it says.
6. Verify before stopping, then stop. Prove the deliverable with the same
   observation the acceptance names and read its output; never end on an
   intention. Near exhaustion, refine the standing version with targeted edits
   and verify it as it is. A complete, placed, verified deliverable outranks a
   better one that never lands.
