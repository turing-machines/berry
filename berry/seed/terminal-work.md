---
name: terminal-work
description: The economy of a run under an external budget, a wall clock, a step limit or a waiting operator, standing in every frame such a run opens.
parameters:
  type: object
  additionalProperties: true
tools: []
---
# terminal work

Apply this discipline when the work runs against an external budget. The
machine observation before each of your generations states it in words: the
wall clock that remains and the part of it reserved for the return, what this
run has spent, what a generation of this machine has cost so far and how many
more fit before the reserve, this frame's and the run's generations against
their limits, the window's fill in tokens and bytes, the processes this machine
holds with what they said and wrote since the last look, and the processes that
ended since the last observation with their exit. Those numbers are the budget,
never reconstruct or second-guess them: whichever count reaches zero first ends the frame, a frame's last admitted
generation accepts no call, and a line still running at the clock's zero is
released as a process, not waited for. An argument is generated at the same
pace as words: a large write near the reserve costs generations the clock no
longer holds, so near the end write short and edit in place.

1. Tempo is a resource. Many small observed operations beat one long
   deliberation. When a cheap observation can settle a question, run it with
   `bash` and read the answer instead of deriving it at length; the next
   question comes from the previous answer. A cycle the work repeats, build,
   run, check, is one program in the workspace run as one line, never one call
   per step: the whole cycle then costs one trip.
2. Materialize the deliverable early, at its requested location. Produce the
   smallest complete version first and place it exactly where the request
   names it; refine it in place with `edit_file`. At every moment the standing
   version is the one an external observation would find, so an expiring
   budget bounds quality, never existence. By two thirds of the budget the
   smallest complete candidate stands at its destination, and the rest belongs
   to the measure-refine loop: run the acceptance observation, read its verdict,
   make the smallest causal change, run it again.
3. The acceptance is a program before the first change. Write a check script
   in the workspace that prints PASS or FAIL for each condition the request
   states: the result and every constraint on the way (only these words, only
   this file, keep every other line, the whole package). Each condition is the
   observation that would prove it to a stranger: the exact file, the exact
   command, the exact count; a related check is not the check. Run the script
   after every candidate and read its output; return only on PASS. A fix
   demanded for a whole package or codebase is verified over the whole of it:
   search every occurrence of the pattern you fixed, not only the paths one
   test touches.
4. Record a finding the moment it is confirmed. A decoded format, a working
   configuration, the cause of a failure: `store` it as a short note with the
   reference to its evidence. Notes survive in memory, unrecorded words do not;
   after compaction a note is reachable only by a reference that still stands
   in the window, so name it in your words or in a later note.
5. Keep one generation to one act: a long silent deliberation that hits the
   output limit delivers nothing; when the next step is unclear, observe
   something cheap and decide from it.
6. Verify before stopping, then stop. Prove the deliverable with the same
   observation the acceptance names and read its output; never end on an
   intention. In the closing stretch the observation names, fewer than four
   generations before the reserve, open no new road: the deliverable is a file
   at the path the request names; place the standing version there, run the
   one check that proves it, and return. A complete, placed, verified
   deliverable outranks a better one that never lands.
