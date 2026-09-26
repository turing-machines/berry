# Personal assistant and continuing conversations

Status: implemented and verified with controlled failure/restart witnesses and
one bounded paid assistant conversation. Date: 2026-09-25.

The personal assistant is the default startup composition for the local server.
Its behavior lives in `bundles/assistant/`, its native execution policy in
`routines/`, and resource selection in `assemblies/assistant.yaml`. Control and
the server know no assistant-specific model sequence or prompt.

## Native conversation policy

OpenAI names the concept "conversation" and the completion event
"response.completed" ([conversation state](https://developers.openai.com/api/docs/guides/conversation-state),
[Responses reference](https://developers.openai.com/api/reference/typescript/resources/beta/subresources/responses/methods/create)).
These primary sources were checked on 2026-09-25. Berry uses those names with
its own content and recording contract; this is not Responses wire compatibility.

`conversation: true` explicitly enables continuing generation in native
frontmatter. It requires both input and output ports. Omission preserves finite
routine completion; `false` is not a second spelling for omission. Classification
and summary routines remain finite. The input schema still governs only the
initial argument. Port messages carry subsequent text, JSON or media.

A conversation without an initial argument waits for input before its first
generation. It holds no Tool slot and issues no inference while idle. Each
complete answer is validated against the routine's output schema and published
as an ordinary output message with this content:

```json
{"type":"response.completed","response":{"id":"<generation-call-id>","content":"The answer"}}
```

Clients recognize these messages by their output direction as well as content
type; user-provided JSON does not become an assistant response.
The ID is the existing machine call ID, not a new identity allocator. Publication,
result consumption, saved context and the transition to input waiting share one
commit. In streaming mode, string fragments remain provisional output; the
completion message is the authoritative full answer, not another text fragment
to append. It can also carry validated structured output. No new Control event
or port kind is added.

Queued messages continue after the complete tool batch. A final answer superseded
by already queued input is retained in context but not published as a completed
answer; generation continues with that input. New input after a published answer
continues the retained context. A failed, refused, incomplete or invalid response
terminates the execution; it does not become an answer or restart automatically.
Cancellation, deadlines and shared allowances retain their existing meaning.

The execution stays finite under its original lifetime budget and deadline.
Receiving another message never refreshes either. Context reduction runs before
the next generation, not during idle waiting. Reopening a committed wait does not
repeat the model or the answer. Ambiguous external inference still becomes
`unknown`; native continuation does not make an external call resumable.

## One chat across bounded executions

The personal assistant presents one continuing chat. Its transcript outlives an
individual execution. Cancellation stops that execution and its effects; it does
not erase the conversation or disable the composer. The next explicit user
message can request a successor with fresh host-defined work limits.

This is the personal assistant's interaction policy. The
[product frame](../PRODUCT_FRAME.md) also permits any compatible agent to use
the shared Conversation UI, a dedicated graphical interface, or background work. Those
target experiences do not turn the assistant into multiple chats or require
every installed agent to remain in an active conversation execution. General
lifetime requirements are in [Resources](RESOURCES.md#separate-lifetimes).

The native binding's pure `resume` procedure selects retained state. Completed
model exchanges and compaction selection survive. A partially completed Tool
batch retains every call's recorded outcome, including calls cancelled before
dispatch. Unanswered input and an interruption notice remain context evidence.
No interrupted call is automatically dispatched again. The successor starts waiting for new input.
Finite routines and external Tools do not implicitly acquire this capability.

Claude uses "resume" for returning to a recorded conversation
([primary reference](https://platform.claude.com/cookbook/claude-agent-sdk-05-building-a-session-browser),
checked 2026-09-25). Berry retains its established execution identity and uses
`previousExecutionId` for the explicit causal link, rather than adopting an
external SDK's session representation.

## Assembly startup and hosting

An assembly may declare `startup: true`. Its entry must accept absent initial
input. Composition checks active bindings before starting anything. Continuing
native conversations reuse the latest startup/continuation execution, including
its terminal status. Opening the app never refreshes its budget or issues
inference; the next send requests continuation. Other startup programs reuse an
unexpired unfinished execution or record a new root with request ID
`startup:<revision>`. Startup identity and continuation links live in history;
there is no separately stored pointer. Opening history never boots a program.

The server entrypoint defaults to `assemblies/assistant.yaml`, installs existing
workspace resources at the supplied path (current directory by default), and
exposes the startup execution ID in its startup output and `GET /machine`.
Other assemblies opt into startup explicitly. The core server receives an
execution ID supplied by composition; it does not interpret native frontmatter.
`npm start -- <state-file> [assembly.yaml] [workspace]` starts this host.
`npm run cli` retains finite execution and history maintenance commands.

The assistant uses the configured OpenRouter streaming generation model,
versioned file Tools, finite command execution and [browser tools](BROWSER.md).
Its summary is another finite native routine. The prompt describes assistance,
evidence, consent-sensitive actions and resource limits without claiming access
to email, calendars or personal data that has not been supplied. Browser actions
remain ordinary declared tool calls. Provider choice stays in the catalog.
The host retains the existing trusted-code/workspace limits; this is not an OS
sandbox. Storage remains outside the workspace.

## Acceptance

Verify idle startup without inference; first question and answer; a follow-up
with media; a real Tool call; another answer retaining earlier context; duplicate
input receipts; cancellation and unchanged budgets. Kill and reopen after a
committed answer and after accepted input. Check that no answer, input consumption
or accepted Tool effect repeats. Exercise lost commit acknowledgements around
answer publication. Run controlled lifecycle witnesses and a separate bounded
paid assistant conversation, with independent history and workspace inspection.

[Conversation witnesses](../tests/conversation.test.ts) exercise idle waiting,
text/media continuation, atomic answer publication, lost storage acknowledgements,
accepted-input recovery, schema and port bounds, compaction, deadlines and
cancellation. [Startup witnesses](../tests/assembly.test.ts) verify retained limits,
new roots after termination and strict startup declarations. The
[server process witnesses](../tests/server-process.test.ts) boot the actual default
entrypoint without inference and kill/reopen an assistant around a first answer,
then pass media and invoke a real file Tool through the SDK and a controlled
HTTP model endpoint. They inspect SQLite independently after shutdown.

`npm run test:assistant` passed on 2026-09-25 using the supplied assistant prompt
and model selection. The first answer retained the project name Cedar. After
closing and reopening the machine, a media follow-up identified the tallest blue
bar, replaced `note.txt` with `Cedar: blue`, and reread it to verify the result.
Five provider requests returned HTTP 200. There were two completed answers, 18
output records, one file write and two reads. Duplicate input was consumed once;
reopening repeated no inference or answer and retained the original limits.
Artifacts are at `/tmp/berry-assistant-live-nucg3z/`. This is acceptance for one
bounded task, not a claim of general personal-assistant quality.

At completion, `npm run check` passed 211 tests and the dependency/type checks.
A separate `npm start` smoke run booted the assistant, exposed its execution ID
through HTTP, and verified zero model calls while idle through both the API and
SQLite. Its report is at `/tmp/berry-assistant-startup-smoke-x_wmgx9i/`.

An application update may add browser tools while retaining the conversation.
Desktop retires the old startup execution and waits. The next user message
continues under the updated native composition and its explicitly configured
permissions, with matching model settings and a validated state format. See
[Assembly](ASSEMBLY.md) and [Tools](TOOLS.md) for the update boundary.

Continuation witnesses additionally cover retained model context after stopping,
one successor across replay and lost commit acknowledgement, and interruption
inside a Tool batch without a repeated effect. Deadline and allowance exhaustion
remain terminal for the original execution; explicit continuation starts idle
under new limits. Client witnesses replay both executions as one chat.
