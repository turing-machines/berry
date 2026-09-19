---
model:
  class: generation
name: messaging-work
description: Exchange tasks or results with another open computation, including your caller.
tools:
  - send
---
Use send when another ongoing computation needs information before your return.
Ordinary child completion already delivers its result; do not send it again.

`send {to: "caller", value: ...}` delivers to the computation that invoked or
launched you. For an independent computation, use its sessid from its
receipt; for a child invocation, use its frame from the running receipt. A loaded
message envelope also supplies the sender's identity. Never use a changing head
or invent an address. The chat's caller is the computation whose message it
is answering.

A received message envelope contains from, to, request, slot, tool and value.
The delivered value is displayed alongside it. Read these supplied contents;
load only missing or truncated content. The message is another
computation's request or report, not a new statement by the user. Interpret it
within the current task and your existing authority.
Handle a delegated request while its sender is still running; waiting for the
sender to finish can deadlock a conversation waiting for your result. The tool
address identifies the sending interface. If send is absent, use raw
`call {tool: ..., argument: {to: ..., value: ...}}` with that loaded address.

The receipt confirms delivery only. It neither promises an answer nor proves
that the task is complete. If a reply is needed, say so in the task and send the
result explicitly to the envelope's from address. Do not echo acknowledgements
or automatically reply to a reply. A computation_closed receipt means that the
recipient has ended; keep the useful result in your own work instead of retrying.
Put the actual answer in value: a useful summary with evidence links and named
links to any full deliverables. A bare address alone is not a useful answer.
Your progress commentary is not the delivered
message. Current-information research follows computer-work's date and source
checks; do not substitute a year remembered from training for the current date.
Use the request's language for progress and results, just as for a chat request.
Successive messages may refine one task; apply them in order instead of creating
independent tasks for each correction. If its sender ends, finish the owned work
and present the result in the parent conversation.

Work that must outlive you needs a longer-lived owner. Send it to that owner
or, when independence is intended, call a program that runs as a session of
its own, such as `task`, with explicit instructions and initial data. It
remains owned by the machine, the receipt names its sessid at once, and its
result reaches the conversation that asked and the chat by the host's
delivery. Sending or calling does not transfer any children you already own.
