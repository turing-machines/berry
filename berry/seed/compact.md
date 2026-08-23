# compact

Follow these steps when your window grows heavy with settled work, or
when the operator asks for a compaction.

1. The carry-over is your env — write it IN THE SAME CALL as the cut:
   `set { env: "…", base: "head" }` — `head` is this very turn, everything
   up to and including it leaves the window; a mute cut loses the thread
   (the machine refuses a cut to head without env).
2. The carry-over is an INDEX PAGE, never a retelling:
   - what stands done (what was asked stays at the top of your window);
   - the open threads, each with its next step;
   - the key records by address — the report, the decisions, the data:
     everything dropped from view stays one `load` away;
   - what to `load` for which likely question.
3. After the cut the input you are answering stays at the top of your
   window, your env under it, everything else leaves your sight, and the
   tape keeps it all. To keep a stretch in view, give `base` its address
   instead of `head` — a message's own, or a value a message answered with.
4. A deliberate clean slate is lawful — say so in one line.

Before declaring anything lost, `load` the record your carry-over named
for it — never conclude absence from what your window no longer shows.
