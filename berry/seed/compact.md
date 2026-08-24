# compact

Follow these steps when your window grows heavy with settled work, or
when the operator asks for a compaction. Compaction folds your window,
never the tape: everything dropped from view stays one `load` away.

1. The summary is an INDEX PAGE, never a retelling:
   - what stands done (what was asked stays at the top of your window);
   - the open threads, each with its next step;
   - the key records by address — the report, the decisions, the data;
   - what to `load` for which likely question.
2. Write it and cut in ONE turn: `set_base { address: "#…" }` — a
   visible address: a message's own column, or a value a message
   answered with — with the index as that turn's OWN WORDS. The words
   stand after the cut and stay in your window; every address written
   in them stays a live edge.
3. A long index outgrows a turn's words: `store` it first, then cut in
   the NEXT turn — `set_base { address: "#<the note's address>" }` with
   one line of words naming it (`summary #…; next: …`) — the cursor moves
   to where the note entered your window and the note stays one load
   away.
   Read the cut gauge: if it reports no named addresses, recover through
   the cut line or pinned input and repeat the cut with the real summary
   address; never continue from reconstructed names.
4. A long trajectory is folded by a child instead: `call { system:
   "#<this routine's address>", base: "base" }` — the child sees your
   whole window, writes the index, stores it and returns; then cut as in
   step 3, naming the returned address.
5. A deliberate clean slate is lawful — say so in one line.

Before declaring anything lost, `load` the record your summary named
for it — never conclude absence from what your window no longer shows.
