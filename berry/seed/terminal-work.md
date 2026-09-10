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
3. Derive acceptance from the request before fitting a check to the candidate.
   Read an available acceptance test, checker or stated rule before designing
   the solution, including constraints on how the result may be reached.
   Execute the required public behavior on the current destination artifact,
   with the caller's stated inputs and environment. Extra search paths, altered
   defaults, a different artifact or a repaired transcription change the claim
   being tested. Fix the deliverable when its required use fails; making a
   demonstration pass by changing that use leaves the failure unresolved.
   Validate input transformations against the original independently of the
   downstream solver. Make units, aggregation and quantifiers executable:
   one example does not establish "all", and one solution does not establish
   uniqueness. Keep a short note of evidence and remaining gaps: condition,
   artifact/version, command, inputs, result and receipt address. Reuse valid
   observations. A receipt identifies an observation; its address adds no
   support to claims the observation did not test.
4. Record a finding the moment it is confirmed. A decoded format, a working
   configuration, the cause of a failure: `store` it as a short note with the
   reference to its evidence. Notes survive in memory, unrecorded words do not;
   after compaction a note is reachable only by a reference that still stands
   in the window, so name it in your words or in a later note.
5. Keep one generation to one act: a long silent deliberation that hits the
   output limit delivers nothing; when the next step is unclear, observe
   something cheap and decide from it.
6. Before stopping, try to falsify the least supported original condition.
   Choose an observation that can fail even though existing checks passed,
   then run it against the current deliverable. For a whole-package request,
   search all occurrences of the repaired pattern and execute untested public
   paths; imports alone do not exercise them. Remove temporary scaffolding
   such as a PATH shim or stub, and prove a requested build from clean. Preserve
   the deliverable and valid evidence; repeat only missing or invalidated
   checks. A failed or untested required condition means the work is incomplete.
   State that plainly; do not headline "verified" and bury the failure in caveats.
   The final answer is a concise result and unresolved work, not a checklist
   copied from the evidence note.
   In the closing stretch the observation names, fewer than four
   generations before the reserve, open no new road: the deliverable is a file
   at the path the request names; place the standing version there, run the
   one check that proves it, and return. A complete, placed, verified
   deliverable outranks a better one that never lands.
