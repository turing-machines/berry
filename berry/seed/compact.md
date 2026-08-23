# compact

Follow these steps when your window grows heavy with settled work, or
when the operator asks for a compaction.

1. Write the carry-over IN THE SAME TURN as the `set_base` call — the
   turn's words stay in your fresh window; a mute cut loses the thread
   (the machine refuses a `set_base` without words).
2. The carry-over is an INDEX PAGE, never a retelling:
   - what stands done (what was asked stays at the top of your window);
   - the open threads, each with its next step;
   - the key records by address — the report, the decisions, the data:
     everything dropped from view stays one `load` away;
   - what to `load` for which likely question.
3. Call `set_base { address }` on the last result you received — the
   message just above your words — in that same turn. The input you are
   answering stays at the top of your window, your carry-over follows
   it, everything between leaves your sight, and the tape keeps it all.
4. A deliberate clean slate is lawful — say so in one line.

Before declaring anything lost, `load` the record your carry-over named
for it — never conclude absence from what your window no longer shows.
