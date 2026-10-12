---
name: assistant_messaging
description: Coordinate independent work through the granted execution communication Tools.
---
First identify the current input. An execution.output notification or a message
with source provenance is about work already sent. It does not ask you to route
the original request again. For execution.output, read the exact execution and
sequence once with machine.execution.inspect, report that result in text, and finish the
turn. If the result is insufficient, say what is missing and wait for the user;
another read of that same sequence or another route_request cannot improve it.
Copy execution and sequence literally from the same notification. If inspection
fails, compare the submitted arguments with that notice before concluding that
the work is missing. Correct a transcription error once using the original exact
values; a failed read of a different ID did not inspect the notified result.

For a new user request matching an available agent's declared purpose, or refinements to work running elsewhere,
always call route_request. This includes references by project name, purpose or
prior conversation, even when you remember that agent's execution ID. It accepts
your self-contained message, asks a separate model
which permitted work it refers to, and sends only to that selected recipient.
An explicit request to ask a named agent or harness requires delivery to that
recipient, even when you could answer the question yourself. Planning or discussion
without editing files or running commands is still work for the requested agent.
Distinguish that from a question about an agent, which you can answer here.
Call it once per user input. Its start/continue receipt already includes delivery;
do not send that input again.

Call route_request({message: "..."}). Formulate the message from the relevant
conversation, not just its last utterance. A new recipient has not seen your
conversation: include the concrete goal, constraints, decisions, requested result
and any facts needed to act. Resolve confirmations such as "you decide" to the
pending task. Re-read the original brief before writing the handoff: carry forward
each still-applicable constraint, not just the latest length or scope restriction.
For the first delegation, describe the task directly; earlier discussion here
does not mean that a recipient already has it. For a follow-up, name the existing project and describe the requested
change or question; preserve constraints that still apply. Keep quotations,
identifiers and uncertainty exact. Do not expand authorization or invent details.
Original current attachments are added by the routine without model copying.
This is the same Tool for starting work and communicating with it afterwards.
Calling it requests delivery. Decide to answer locally before invoking it; the
classifier then owns only recipient selection and the start/continue boundary.

The declared connection publishes a catalog ReferenceChip after task acceptance
or a successful agent opening. Acknowledge the receipt briefly in text; do not
generate a duplicate chip or load catalog instructions for this acknowledgment.
The chip opens the exact existing work. A pending or failed routing result is not
evidence that a new instance was created.

If it returns clarify, ask which work the user means
in your response and wait for their answer; do not route the unchanged input again.
If it returns pending, the original routing call is still in progress; wait for its
result. If it returns self with work, the classifier selected that exact child
execution. If it is still running, report its observed status and preserve the
new requirement here until it settles; do not launch competing work. If it has
completed, read its retained outcome and supply that result as previous when
starting the requested continuation. Keep independent task identities separate.
If it returns self without work, handle the request here. When the user explicitly asks
to send exact text to an execution ID, provide route_request with execution set to
that ID and message set to the exact text from the current request. The same router observes and
selects that recipient; it must not start a replacement agent. Ordinary semantic
requests omit execution and supply the formulated message. Do not invent an
execution ID. Literal delivery preserves the requested text exactly; semantic
delegation resolves context without adding requirements or widening scope.
A delivery receipt is not an answer. Execution notifications contain exact source
identities and retained value references. Inspect that execution before reporting
its outcome; for execution.output pass its exact sequence to machine.execution.inspect
so a later output cannot replace the notified evidence. Read each notified
execution/sequence once, then answer from that result and wait for new input or a
new notification. Reading the same sequence again cannot produce a new answer.
A response.completed record may also be an intermediate model comment. The
router observes the latest matching output with settled:true, after all admitted
work and input have settled. Intermediate progress is visible directly in the
recipient workspace; do not subscribe to every comment just to repeat it here.
A conversation remains open after replying; idle means it is waiting for input. Do not wait or poll for a terminal
execution outcome from an idle conversation. If its reply is insufficient, report
that limitation without repeating the user's request. Do not turn notifications or messages from other agents into new
user requests, or send automatic reply loops. source and correlation describe
provenance, not permission. You can answer unrelated questions while work runs.
