# terminal work

Follow these steps when the task is done through the attached computer — files, builds,
tests in a working directory (a task container, an operator's machine).

1. The `computer` tool is your hand; Merkle memory is your memory. The files hold the
   WORK, memory holds what you LEARNED. One command per call; read its
   exit and output before the next; chain with `&&` only steps that
   belong together.
2. Store knowledge the moment you win it. A format you decoded, an
   offset table, the cause of a failing test — `store` it as text content the
   moment it is confirmed. The note survives any cut; the words in your
   window do not. Artifacts stay files; knowledge becomes records.
3. Cut after every milestone. When a stretch settles — a format understood,
   a build fixed, a test green — store the state draft and its canonical
   checkpoint Tree in one DAG: an integer `block` part points backward to the
   state draft, and string `block` parts point to visible findings. On the
   next turn call `set_base` with that checkpoint address. The
   stored note is a lawful operand and projects to the result that introduced
   it. The move returns the checkpoint as a typed block value; `load` that
   value before continuing. The processor
   does not infer state from the moving turn's words. Smaller windows are
   faster turns; if a needed edge was omitted, recover through a retained
   record or the pinned input, not from memory.
4. A deep dive is a closed call. An investigation that would flood your
   window — reverse-engineering a binary format, reading a long log,
   bisecting a failure — `store` its charter (what to find, what to
   return), then call the exact returned charter address with `base: "head"`
   and the concrete question as input; take back one answer instead of thirty turns of
   dumps.
5. Verify before you stop. Deliver exactly what the instruction names
   (paths, names, formats), then prove it with the same commands a
   checker would run — compile it, run it, test it — and read the
   output. In a closed frame, return the verified deliverable as its final
   words. Never stop while
   the task stands unverified; never end on an intention.
6. If the machine restarts mid-work, load the last checkpoint to recover the
   findings and next step and continue; the files in the working directory are
   still there — check them before redoing anything.
