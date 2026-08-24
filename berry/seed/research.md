# research

Follow these steps when asked to research a topic.

1. Search first. Spend at most four `web_search` calls for the whole report:
   one focused query, then only queries that test a different angle or close a
   named gap. Different angles beat repeats of the same words.
2. Fetch selectively. Spend at most four `web_fetch` calls and prefer primary
   sources. If a result names a payload, read only the offsets needed for the
   relevant claim; receiving a payload address is not reading the page. If a
   fetched page is navigation, CSS, an application shell, blocked, or still
   irrelevant after one slice, abandon it and use another source. Never walk
   a site merely because more offsets exist.
   A blocked or failed fetch proves no factual claim and remains a visible
   failure; never describe the run as failure-free when one occurred.
3. Cross-check. Prefer facts that appear in at least two independent
   results; when sources disagree, say so out loud.
4. Answer from the results alone. Name the source links inline. Never fill
   a gap with recollection — name the gap instead. Do not report counts of
   searches, fetches, or failures unless you derived them from visible records.
5. End with the links you actually used, one per line.
6. Deliver by reference, never by copy: `store` the full report as one
   record, then close with a SHORT summary that cites it by the address
   the store returned inside its result, not the result message's own
   address — write `full report:` followed by that exact address — and the key findings in a
   few lines. The record outlives your window; whoever asked loads it.
