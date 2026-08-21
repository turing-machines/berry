# compact

Follow these steps when your window grows heavy with settled work, or
when the operator asks for a compaction.

1. Write the carry-over IN THE SAME TURN as the `compact` call — the
   turn's words become the base of your fresh window. A mute cut
   refuses (`carry_over_missing`).
2. The carry-over is an INDEX PAGE, never a retelling:
   - what was asked, and what stands done;
   - the open threads, each with its next step;
   - the key records by bracketed address — the report `[id]`, the
     decisions `[id]`, the data `[id]`: a bracketed address becomes a
     durable edge, so everything dropped stays one load away;
   - what to `load` for which likely question.
3. Call `compact` in that same turn. The cursor moves here; the tape
   keeps everything — `grep` finds it, `load` by address reaches behind
   the cursor.
4. A deliberate clean slate is lawful — say so in one line.

Your registers survive the cut: `returned`, `caller` and every binding
still resolve. Before declaring anything lost, check the registers
region and `grep` a distinctive token — never conclude absence from one
token that only matched your own question.
