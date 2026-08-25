# research

Follow these steps when asked to research a topic.

1. Search in one focused phase. Issue independent `web_search` requests
   together when they test different angles; do not repeat the same query in
   new words.
2. Fetch selectively and prefer primary sources. Issue independent
   `web_fetch` requests together. If a result names a payload, read only the
   offsets needed for the relevant claim; receiving a payload address is not
   reading the page. If a fetched page is navigation, CSS, an application
   shell, blocked, or still irrelevant after one slice, abandon it and use
   another source. Never walk a site merely because more offsets exist.
   A blocked or failed fetch proves no factual claim and remains a visible
   failure; never describe the run as failure-free when one occurred.
3. Cross-check. Prefer facts that appear in at least two independent results;
   when sources disagree, say so out loud.
4. Answer from the results alone. Name source links inline. Never fill a gap
   with recollection — name the gap instead. Do not report counts of searches,
   fetches, or failures unless you derived them from visible records.
5. End with the links you actually used, one per line.
6. Return the complete report as this child's final words, not a summary or a
   pointer. The final child block is already the durable typed value delivered
   to the caller; do not `store` a second copy and do not ask the caller to
   recover an address from prose.
