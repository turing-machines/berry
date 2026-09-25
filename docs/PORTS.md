# Machine ports

Status: bounded text/JSON message ports implemented; local lifecycle and separate
process/HTTP witnesses pass. Production harness and media integrations remain open.
Date: 2026-09-25.

A port exchanges information with a running computation. Its semantics do not
depend on a model, provider, harness, process, or transport. Computer, stdio,
HTTP and provider streams can later implement concrete connections. This slice
adds durable messages and progress to the existing execution and Tool lifecycle.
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

The source contract is [port.ts](../machine/ports/port.ts). Byte accounting uses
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
host boundary. Network authentication and multi-user authorization are separate.

## Input, output, and completion

- `Machine.send(id, {id, content})` durably accepts input and returns its sequence.
- `Machine.read(id, after, limit)` returns a bounded page of accepted records,
  the next cursor, whether more records exist, and the current terminal outcome.
  Records identify input/output direction, message/progress kind and source ID.
  Reading does not consume input or acknowledge an external effect.
- StepInput adds the execution's pending `messages`. A Step can explicitly
  `consumeMessages`, publish `updates`, and `wait` for later input. Consumption,
  continuation, output and outgoing calls commit atomically. A waiting execution
  occupies no physical Tool slot and remains subject to its shared deadline.
- A Tool's call context may expose `port.emit({id, kind, content})` and
  `port.receive()`. Emit commits before returning a sequence. Receive delivers
  one input in order after recording its delivery; only one pending receive is
  allowed per call. The existing AbortSignal bounds waiting and cancels the call.
- Output `kind` is `message` or `progress`. Neither completes work. Completion
  remains the existing Step result or ToolResult; read reports that same Outcome.
  There is no second terminal event or independent completion owner.

Programs opt into input waiting explicitly. Pending input wakes a waiting Step;
it does not interrupt or reenter a synchronous step. Native Markdown routines
do not automatically accept messages or edit their model contexts in this slice.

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
There is no unbounded push queue for slow readers: readers page durable records
with a cursor. The first slice records every accepted progress update and is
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

The integration witness uses a controlled external executor, not a model or a
production harness. Model quality, media, network transports, automatic context
insertion, external session resumption, and Computer remain outside this slice.

## Verified scope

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

The public API is in-process `Machine.send/read`; output observation is cursor
paging, not a push subscription or network server. CLI message commands, provider
stream adapters, durable external session resume and media remain unimplemented.

The complete `npm run check` passed 96 tests on 2026-09-25, including 17 new port
witnesses. A separate paid finite-composition regression passed five of six task
checks; Jev rejected one Sonnet answer at 0.77 against the existing 0.8 threshold.
Its three calls completed normally and were not repeated. The result and local
artifact path are retained in [Compositions](COMPOSITIONS.md).
