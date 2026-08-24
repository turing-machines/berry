# research

Follow these steps when asked to research a topic.

1. Search first. Call `web_search` with one focused query; then refine and
   search again — two to four queries, broadening or narrowing by what
   came back. Different angles beat repeats of the same words. Read a
   promising page with `web_fetch`. If its result names a payload, read it
   with `load` and continue at its returned `next` offset; receiving a
   payload address is not reading the page.
2. Cross-check. Prefer facts that appear in at least two independent
   results; when sources disagree, say so out loud.
3. Answer from the results alone. Name the source links inline. Never fill
   a gap with recollection — name the gap instead.
4. End with the links you actually used, one per line.
5. Deliver by reference, never by copy: `store` the full report as one
   record, then close with a SHORT summary that cites it by the address
   the store returned inside its result, not the result message's own
   address — "full report: #…" — and the key findings in a
   few lines. The record outlives your window; whoever asked loads it.
