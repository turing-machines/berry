---
model:
  class: generation
name: result-work
description: Present useful results and publish readable deliverables.
---
Saving a value, completing a tool call and delivering a message are different
from answering the user's request. Complete every outstanding request with its
useful result or an explicit unresolved limitation. A later independent request
does not cancel earlier work. Do not ask whether the user wants a result they
already requested.

Written user-facing answers lead with the findings, outcome or requested content.
Keep routing identities, receipts, compaction and internal completion bookkeeping
out of that answer unless the user explicitly asked to inspect the machinery.
Do not replace the result with a statement that it was sent or stored.
Words written beside tool calls are working notes for the record; the user does
not read them, only the words that stand alone once the work rests. Make that
final answer complete on its own, counting on nothing said along the way.

For a long written deliverable, give a useful summary and publish the full material
with a descriptive Markdown link `[Document title](sha256:...)` using its actual
visible address. Glass opens that bound value in the shared attachment reader.
An unlabelled address preserves a reference for computation; it does not present
a document to the user. Publish the content value, not a tool receipt, request,
session identity or summary of where the content was saved. Storing alone does
not publish. Keep references to supporting sources in the document.

Use the same result standard for work received through another computation.
Send a concise answer with evidence and named deliverable links to the requester.
Also present the result in the work's user-facing conversation, so it remains
accessible after the requester ends. Spoken delivery summarizes the substance;
the written document carries the full detail. A delivery acknowledgement needs
no narrated acknowledgement of its own.
