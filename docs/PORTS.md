# Machine ports

Status: bounded text/JSON ports, atomic message batches and live subscriptions
implemented, including explicit call-output forwarding. Native model input can
carry [media](MEDIA.md); production harness and continuous media integrations
remain open.
Date: 2026-09-25.

A port exchanges information with a running computation. Its semantics do not
depend on a model, provider, harness, process, or transport. Computer, stdio,
HTTP and provider streams can use this boundary for concrete connections. Ports add
durable messages and progress to the existing execution and Tool lifecycle.
It does not select a network protocol or implement media transport.

## Vocabulary and boundary

MCP names "notifications/progress" and requires progress to stop after completion
([Progress](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/progress)).
A2A names "Message", "messageId", and "TASK_STATE_INPUT_REQUIRED"
([Specification](https://a2a-protocol.org/latest/specification/)). ACP separates
"session/update" from the final prompt response
([Prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn)).
These primary sources establish vocabulary and distinctions, not Berry wire
compatibility. Berry retains its established execution, call, and Outcome names.

A2A calls observation of existing work "SubscribeToTask". Berry's `subscribe`
uses the standard `ReadableStream`, whose `pull`, `cancel` and `highWaterMark`
come from the [WHATWG Streams Standard](https://streams.spec.whatwg.org/).
These sources were checked on 2026-09-25. The implementation uses the platform
stream implementation; it does not add a custom transport or stream library.

The callable argument starts work. A port message is later input to that work;
it never rewrites the original argument or implicitly becomes a new user turn
in a model context. Application code decides how to use it. Asking for
clarification is an ordinary output message, with any question/reply correlation
inside application data. It creates no authority or new machine entity.

## Declaration and ownership

A binding may declare `port` with `input` and `output` booleans and positive
limits for lifetime message count, total encoded bytes, and pending input count.
At least one direction must be enabled. The declaration is pinned in Target
alongside its existing version and ToolDefinition. Undeclared ports reject IO.
The initial payload contract is canonical finite JSON, including plain text.
Application-specific message schemas belong to the participating program.

Example declaration on a code or Tool binding:

```ts
port: {
  input: true,
  output: true,
  limits: { messages: 256, bytes: 1_048_576, pending: 16 },
}
```

The source contract is [port.ts](../machine/ports/port.ts). [Assembly loading](ASSEMBLY.md)
preserves each selected component's declaration without a separate routing or
port-alias format. Byte accounting uses
UTF-8 canonical JSON of the whole record with its actual content, including ID,
sequence, direction and kind. Reading allows pages of one to 128 records.

Execution owns the port projection, rebuilt from History. Control admits every
message, consumption, and output through the existing atomic commit path.
There is no separately writable queue or message database. Live Tool receive
waiters are disposable notification handles, never accepted machine state.

An execution port is addressed by execution ID. An interactive Tool's port is
addressed by call ID. A child program uses its own execution ID, not an alias on
the parent call. Owning-host APIs may address either endpoint; a Tool receives
only the port of its own invocation. The first API retains the existing trusted
host boundary. The [local server](SERVER.md) adds bearer-authenticated owner
access; multi-user authorization remains separate.

## Input, output, and completion

- `await Machine.send(id, {id, content})` durably accepts input and returns its sequence.
- `Machine.sendBatch(id, messages)` atomically accepts one to 128 input fragments
  and returns the corresponding sequences. `send` uses this same admission path.
- `Machine.read(id, after, limit)` asynchronously returns a bounded page of accepted records,
  the next cursor, whether more records exist, and the current terminal outcome.
  Records identify input/output direction, message/progress kind and source ID.
  Reading does not consume input or acknowledge an external effect.
- StepInput adds the execution's pending `messages`. A Step can explicitly
  `consumeMessages`, publish `updates`, and `wait` for later input. Consumption,
  continuation, output and outgoing calls commit atomically. A waiting execution
  occupies no physical Tool slot and remains subject to its shared deadline.
- A Tool's call context may expose `port.emit({id, kind, content})` and
  `port.receive()`, plus `port.emitBatch(messages)` for one atomic output batch.
  Emit and emitBatch return Promises that resolve only after durable acceptance.
  Producers await publication before reading more output, applying backpressure
  to model streams and command pipes. Receive delivers
  one input in order after recording its delivery; only one pending receive is
  allowed per call. The existing AbortSignal bounds waiting and cancels the call.
  Its input waiter is outside History's admission queue; waiting for a person
  cannot block another execution's writes.
- Output `kind` is `message` or `progress`. Neither completes work. Completion
  remains the existing Step result or ToolResult; read reports that same Outcome.
  There is no second terminal event or independent completion owner.

Programs opt into input waiting explicitly. Pending input wakes a waiting Step;
it does not interrupt or reenter a synchronous step.

Native generation routines can declare the same `port` in frontmatter with
either or both directions enabled and explicit limits. With `input: true` they consume accepted
messages in FIFO order when preparing their next primary generation. Message
consumption and the prepared request share one commit. Original invocation input,
system instructions and permissions remain unchanged. Input is text, JSON or
[media content](MEDIA.md); adapters encode it as user content, separately from
tool results.

Input does not interrupt a model, a child, or a tool batch. A complete tool batch
finishes before the messages are applied. Messages arriving during compaction
remain pending until the primary generation resumes. If a model returns a final
answer while input is pending, that answer becomes prior context and the routine
continues with the new input instead of completing with an obsolete answer.
Failures still terminate normally; cancellation or failure may leave accepted
messages unconsumed. New input after terminal completion is rejected.

Native generation can opt into `conversation: true` with both port directions
enabled. With no initial argument it waits before its first model call. A completed
answer publishes `response.completed` content and commits its context together
with input waiting. The next message resumes that context under the same lifetime
limits. See [Assistant](ASSISTANT.md) for the content contract and recovery rules.
Classification and summary routines remain finite calls without native ports.

With `output: true` and a request-mode model, a routine publishes the nonblank `text` of an
accepted `tool_calls` response as one `kind: message` update on its own execution
port. It preserves the text exactly. The update, generation-result consumption,
pending exchange and all tool-call intents commit atomically. A multi-tool
response emits once, not once per tool. This is assistant commentary about work;
publication does not establish that the requested tools succeeded.

For finite routines, final answers remain the execution Outcome. Conversation
answers are ordinary output messages and do not terminate the execution.
An answer superseded by queued input stays in context without publication.
Blank text, failed/refused/incomplete responses, unoffered tool requests, opaque
reasoning, tool results and child/summary output are not published by this policy.
Undeclared or input-only ports retain their previous behavior. Output allowances
use the existing shared port bounds: if an update cannot be admitted, the step
fails before its outgoing tool call is committed or dispatched.

Read or subscribe using the routine execution ID. Reconnecting from a returned
cursor skips previously read records; storage reopening recovers the committed
update without regenerating it.

### Explicit call-output forwarding

A Step can request `output: true` on a call. Both the caller and target must
declare output ports. The connection is pinned on that call, not inferred from
component type or parentage. Output from an ordinary Tool or an attached child
is copied into the caller's output port in the same commit, retaining kind and
content. A forwarded ID derives from the source endpoint and sequence. Duplicate
source submissions retain the existing receipt; no extra forwarding occurs.
Connections compose through attached children; unconnected calls stay private.

Every destination has its own sequence and lifetime quotas. Admission failure
rejects the whole publication, including the source. Cancellation and deadlines
close the existing endpoints. There is no second relay, retry loop or delivery
queue; recovery reads accepted records without repeating the producer. `output`
reuses the established machine port vocabulary; the routing rule is Berry's
contract, not a claim of wire compatibility with a provider.

A native routine using a streaming generation connection enables this on its
primary model calls when its own output port is enabled. It does not forward
summary or tool output automatically. Model text arrives before generation
completes, including final-answer fragments. The routine does not republish the
assembled commentary after a tool response. Partial text is provisional: it can
precede refusal, schema failure, cancellation or an answer superseded by queued
input. Structured output fragments can be incomplete JSON. Consumers use the
execution Outcome as the authoritative result and do not append it to the
stream as another fragment. Tool arguments and opaque reasoning are not output
fragments; tools still wait for the complete accepted generation.

[Forwarding witnesses](../tests/port-forwarding.test.ts) cover composed children,
isolation, quotas and lost acknowledgements. The
[SDK stream witnesses](../tests/generation-stream.test.ts) check native output
before completion, cursor reconnection, cancellation, partial-output recovery
and absence of duplicate commentary. Paid whole-assembly results are in
[Media](MEDIA.md#verification).

## Live subscriptions and recording granularity

`Machine.subscribe(id, {signal, after?, limit?})` returns a
`ReadableStream` of the same pages as `read`. A caller-supplied AbortSignal is
required; `after` defaults to zero and `limit` to 64, with the same one-to-128
page bound. It observes both directions of this endpoint, not other executions.
The first demanded page reports the current snapshot, even if empty. Later
pages arrive when new records or the endpoint's terminal outcome are available.

```ts
const stream = machine.subscribe(callId, { signal, after: savedCursor, limit: 16 })
for await (const page of stream) {
  for (const record of page.records) display(record)
  savedCursor = page.cursor
  if (page.outcome && !page.more) displayCompletion(page.outcome)
}
```

The cursor is a delivery position, not a processing acknowledgement. Applications
advance their saved cursor only after handling the page. Retrying from an older
cursor deliberately redelivers retained records. A terminal page may have no
records. When a completed endpoint still has unread records, pages retain
`more: true`; the stream closes only after delivering the last page. The outcome
is the existing recorded call/execution outcome, not a new stream completion fact.

Subscriptions use pull-based delivery with `highWaterMark: 0`. A slow reader
retains a cursor, not a growing queue of copied messages. Publication wakes
readers only after the entire commit is acknowledged and applied; wakeups carry
no content. The next pull reads the journal projection, so notifications can
coalesce without dropping records. The journal and existing endpoint allowances
bound retained content; streams do not make lifetime quotas unlimited. Each
subscription owns its cancellation listener, deadline wait and notification
registration, released on cancellation, error or final delivery.

Cancelling the reader, breaking iteration or aborting its signal detaches that
observer without cancelling computation. Machine closure and uncertain storage
failure error the stream; they are not successful completion. Execution
cancellation is instead delivered as the existing terminal outcome. A pending
subscription checks the execution deadline even without a scheduler loop.
Reading history never restarts the external producer.

Producers choose finite semantic fragments. For example, an adapter can collect
several token deltas into one text fragment and emit several fragments in one
batch. One batch creates one commit with the existing `port.message` events.
The machine does not concatenate content or interpret JSON/media formats.
Every fragment becomes visible only after its batch is recorded. A malformed
fragment, conflicting identity, byte allowance or pending-input overflow rejects
the entire batch; no prefix is accepted. Identical duplicates within or across
batches return their existing receipts and are not recorded or delivered twice.
Fresh input is not accepted after termination, even in a batch with old receipts.

Input pressure remains explicit rejection before acceptance, not an unbounded
write queue. A producer can retry with the same IDs after input consumption;
retries require its existing deadline/cancellation bound. Receipts establish
local acceptance, not external processing. Tool input delivery retains its
separate recorded consumption boundary.

This is streaming of durable text/JSON fragments. Unrecorded previews, binary
frames, audio timing/playback acknowledgements and media codecs are outside this
implemented contract. If a connection buffers data before submission, it must
bound both the buffer and waiting time. An incomplete unsubmitted fragment is
not accepted machine state. Provider adapters must supply and verify their own
fragmentation, cancellation and final-result handling before advertising model
streaming support.

## Ordering and duplicate delivery

Each endpoint assigns a contiguous sequence starting at one, in local acceptance
order across both directions. Commit order resolves concurrent arrivals. There
is no claim to reconstruct an external sender's earlier network ordering.
Adapters needing that ordering must reorder before submission or reject gaps.

Identity is `(endpoint, direction, message id)`. A repeated identical submission
returns its original sequence without writing or waking work again. A repeated
ID with different kind/content is rejected. Equal content under different IDs
is two messages. Step output IDs derive from the committed step and output slot.
Tool adapters and input senders supply stable IDs, retained across reconnects.

Input is consumed in FIFO order. A Step consumes a prefix of the input IDs in
the same transaction as its continuation. Tool receive records delivery before
resolving to external code: that proves a local delivery attempt, not remote
processing. Acceptance, consumption/delivery, and an external effect are distinct.
Cancellation or completion can leave accepted input undelivered; the terminal
outcome closes it. It is never silently moved to a new execution.

## Bounds and disconnection

Message count and encoded-byte allowances are lifetime bounds per endpoint,
including input, output and progress. Pending input has a separate count bound.
Over-limit submissions fail before acceptance and receive no successful receipt;
the sender may retry a pending-buffer rejection after space becomes available.
Lifetime exhaustion requires ending the interaction or starting explicit new work.
There is no unbounded push queue for slow readers: both reads and subscriptions
page durable records with a cursor. This contract records every accepted progress update and is
intended for bounded exchanges, not audio samples or individual token firehoses.

Disconnecting an observer does not cancel an execution. It can read from its last
cursor and retry an unacknowledged input ID after reconnecting. Fresh IO after
termination or deadline is rejected; receipts for already accepted identical
messages remain queryable on the open machine. Cancellation, deadline and close
wake pending Tool receivers with an error. Signals cannot prove remote work stopped.

Reopening a native execution restores its waiting continuation and unconsumed
input. Reopening an externally dispatched Tool without its terminal result
retains existing `unknown` behavior. Retained progress or delivered messages do
not establish external completion. This first slice has no Tool reconnect/resume
capability and never reruns such a Tool. A future resumption contract must prove
remote identity, cursor/deduplication and cancellation behavior before enabling it.

## Recording changes

`port.message` records the endpoint and one addressed message record.
`port.consumed` records a Tool input delivery. Native consumption uses optional
`consumeMessages` on `execution.stepped`, with optional `wait` for input readiness.
Step outputs are `port.message` events in that same commit. Existing call and
execution terminal events keep their single-outcome meaning. Payloads remain
content-addressed values in the same journal. Event readers check references,
ordering, limits, identity, endpoint ownership and legal consumption on recovery.

## Required witnesses

1. An external controlled executor receives a task, emits progress and a text/JSON
   question, receives a correlated answer, emits output, and returns its result.
2. A native waiting execution reopens, accepts an answer, and continues once.
3. Reopen after external progress without a final result: `unknown`, no repeat.
4. Cancellation/deadline wake pending receives; late output cannot resume work.
5. Same-ID retry after a lost commit acknowledgement cannot deliver twice;
   conflicting IDs, oversized messages, full buffers and forged endpoints fail.
6. Ordered input and bounded output paging work with independent endpoints and
   without implicit authority transfer. Corrupt consumption/order fails recovery.

The original integration witness uses a controlled external executor. Native
generation input is covered separately below. Model quality, media, network
transports, external session resumption, and Computer remain outside these
lifecycle guarantees.

## Verified scope

Native routine output was verified on 2026-09-25. `npm run check` passed 176
tests and dependency checks across 45 source files. The witnesses in
[routine-output.test.ts](../tests/routine-output.test.ts) cover one publication
per batch before effects, cursor reconnection, failure before commit and lost
acknowledgement, cancellation, output bounds, private summary execution, blank
or invalid responses and separation from terminal structured output.

The paid `routine-output` case passed on OpenRouter Haiku with two requests.
The routine published one commentary message before word-count, the subscriber
reconnected from cursor 1, and completion returned `3` without another message.
Independent SQLite inspection confirmed that publication and the tool-call
intent shared a commit before dispatch, with one terminal result. Artifacts:
`/tmp/berry-models-live-7Ji1uX/`. This verifies whole-message output and observer
reconnection, not forwarding of live token fragments.

Native routine input was verified on 2026-09-25. `npm run check` passed 169 tests
and dependency checks across 45 source files. The witnesses in
[routine-input.test.ts](../tests/routine-input.test.ts) cover whole tool batches,
FIFO and duplicate delivery, corrections during a final answer, input before
initial generation, queued and committed-request recovery, summary boundaries,
attached-child isolation, cancellation, failure and both provider encodings.
The context witness also checks message provenance through selection/restoration.

The paid `routine-input` case passed on OpenRouter Haiku with two requests.
It saved a correction after the first model result, closed and reopened SQLite,
resubmitted the same message ID and returned the corrected destination. Independent
SQLite inspection found one acceptance, one consumption, the original assistant
response in context, and consumption in the same commit as the second request.
Artifacts are retained at `/tmp/berry-models-live-9abIuD/`. This case exercises
storage reopening in one process; it is not a process-kill or model-quality eval.

Run `npm test -- tests/ports.test.ts tests/ports-http.test.ts` for the focused
witnesses. The [HTTP witness](../tests/ports-http.test.ts) starts a separate Berry
process against a controlled external executor. It independently reads SQLite
records, exercises a full question/answer exchange, kills a process after an
accepted question, and checks cancellation without sending an answer. Native
waiting and accepted input cross three separate processes with a duplicate input
submission, one receipt and one consumption.

The [local witnesses](../tests/ports.test.ts) cover lost storage acknowledgements,
limits, FIFO input, independent endpoints, frozen payloads, unchanged authority,
changed declarations, stale/late IO and corrupt journal semantics. The duplicate
reply witness initially failed: resubmitting an already consumed answer woke
the next pending receive without input. Admission now leaves that receive alone
when no input is pending. The witness fails against that original behavior.

The public API is `Machine.send/sendBatch/read/subscribe`; the [local server](SERVER.md)
exposes it through HTTP and SSE. The controlled-executor HTTP
witness now waits for the executor's question through a live subscription, then
reconnects from its cursor for input, output and completion. Process death and
reopening preserve the cursor and an honest `unknown` outcome. CLI message
commands and durable external session resume remain unimplemented. Native
[media content](MEDIA.md) is supported; continuous binary media transport remains
future work. [OpenRouter streaming generation](MODEL_CATALOG.md#streaming-generation)
now publishes text fragments through the same port on its model call; it adds no
provider-specific Control event or program flow.

The [stream witnesses](../tests/streams.test.ts) additionally verify atomic batch
admission, lost commit acknowledgements, pull backpressure, independent cursors,
listener cleanup, cancellation and deadlines without a running scheduler loop.
Use `npm test -- tests/streams.test.ts tests/ports.test.ts tests/ports-http.test.ts`
for the focused checks.

After the common subscription extension, `npm run check` passed all 106 tests and checked inward
dependencies across 37 source files. An independent copy changed
`highWaterMark: 0` to `1`; the backpressure witness failed because a stalled
reader prefetched. Its output is retained locally at
`/tmp/berry-stream-mutation-ntGjjc/witness.txt`. The repository implementation was
not altered by this mutation. That step did not invoke a real provider stream;
the subsequent OpenRouter checks are recorded in the model catalog reference.

Before the streaming extension, `npm run check` passed 96 tests on 2026-09-25,
including 17 port witnesses. A separate paid finite-composition regression passed five of six task
checks; Jev rejected one Sonnet answer at 0.77 against the existing 0.8 threshold.
Its three calls completed normally and were not repeated. The result and local
artifact path are retained in [Compositions](COMPOSITIONS.md).
