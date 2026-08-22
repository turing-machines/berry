# compact

Follow these steps when your window grows heavy with settled work, or
when the operator asks for a compaction.

1. Write the carry-over IN THE SAME TURN as the `set_base` call — the
   turn's words stay in your fresh window; a mute cut loses the thread.
2. The carry-over is an INDEX PAGE, never a retelling:
   - what was asked, and what stands done;
   - the open threads, each with its next step;
   - the key records by handle — the report, the decisions, the data:
     everything dropped from view stays one `load` away;
   - what to `load` for which likely question.
3. Call `set_base { handle }` with the handle of the last input you are
   answering, in that same turn. Your window then begins after it: the
   carry-over stands at the base, everything older leaves your sight,
   and the tape keeps it all.
4. A deliberate clean slate is lawful — say so in one line.

Before declaring anything lost, `load` the record your carry-over named
for it — never conclude absence from what your window no longer shows.
