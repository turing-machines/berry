# AG-UI finite-run adapter

The normal host publishes an authenticated AG-UI SSE endpoint at
`POST /resources/ag-ui/events`. `GET /resources/ag-ui` describes its profile.
It uses AG-UI 1.0 (`@ag-ui/core` 1.0.1); tests use the independent official
`@ag-ui/client` 1.0.1 `HttpAgent` as the real peer. The existing host bearer token,
Origin checks, request bounds and machine admission remain authoritative.

## Composition and identity

An external trusted frontend selects an ordinary finite public export through
`RunAgentInput.forwardedProps.target`. The complete validated RunAgentInput is
its native argument, including messages, explicit client state and context.
The export must declare a compatible input schema and implement its own turn
policy. This endpoint does not redirect to the selected conversation or translate
an arbitrary existing conversation into a new lifecycle. A thread ID is a client
correlation label, not machine State ownership or a conversation registry.

`[target, threadId, runId]` determines the ordinary start request identity. Native
History retains the exact entire input, binding, grants, fixed deadline, calls
and result. Repeating the same complete request replays that admitted execution,
including across backend restart and unavailable/removed bindings. Changing its
input under the same identity is refused. A new run ID means new bounded work.
No second thread/run registry or protocol-specific Control type exists.

The same routine can use normal models, Tools and child routines under its
prepared permissions. Client tool definitions cannot install executable Tools or
expand grants. Nonempty `tools` and `resume` are refused: frontend Tool execution
and interrupt/resume are not negotiated capabilities of this finite-run profile.
Conversation waiting is never relabelled as a successful terminal AG-UI run.
Application state in input is data supplied by the frontend, not a privileged
write to retained machine State.

## Output and lifetime

The adapter reads bounded execution-event pages from the existing journal,
preserving accepted order on live observation and completed-run replay. It
projects native root calls and retained visible assistant chunks
to standard tool/message event families. A completed response closes its existing
message without repeating its visible prefix; partial text survives failure and
cancellation. Generation/classification call payloads
and private reasoning are excluded. A completed native result produces
RUN_FINISHED; cancellation uses its standard cancelled outcome; failed, deadline
and unknown outcomes use RUN_ERROR. No invented streamed tokens or reasoning.
A composition may explicitly publish `{type:"ag-ui",event:{...}}` on its output
port for STATE_SNAPSHOT, STATE_DELTA, ACTIVITY_SNAPSHOT, ACTIVITY_DELTA and CUSTOM.
These are authored application projections, not a mirror of all user State.
Messages/lifecycle/call events cannot be forged through this escape hatch.

Disconnect stops observation only. Work retains its original allowance and
continues under Host. Explicit owner cancellation uses
`POST /resources/ag-ui` with `{operation:"cancel",target,threadId,runId}`. Lost
responses are recovered by resubmitting the same run, never a fresh run ID.
Replayed message/call IDs are stable; peers must treat replay as reconstruction,
not concatenate duplicate text into a previously applied stream.

Maximum input/event: 1 MiB. HTTP resource streams retain the existing backpressure
and connection bounds. History and native allowances remain the storage/work
bounds. Unsupported protocol versions and unknown top-level fields are refused.

This is an owner API for trusted frontends. Never embed its bearer credential in
agent-authored pages: those use publication-bound HTML/MCP App actions instead.

## Attached instance observation

A packaged offer may explicitly declare `scope: instance` and `events: ag-ui`.
Its existing publication retains that read authority and the original instance;
an updated surface cannot change either. The HTML bridge exposes
`berryUI.events({executionId?, after?})`, returning `{events, cursor, more}`.
Omitting the execution selects the attached instance's latest continuation.
Explicit executions must belong to that original root/continuation chain or its
recorded children. Generation mismatch, retired publication, stale revision and
other instances are refused. Opening, polling and reconnecting never invoke,
resume, cancel or install work. Pages receive no owner bearer credential.

Both transports use one projection and the official AG-UI event validator.
Native `next` transitions use ACTIVITY_SNAPSHOT (`execution.position`), with the
exact next target, carried input and previous outcome. Each observation page
also contains an ACTIVITY_SNAPSHOT (`execution`) of current public status, input,
position, outcome and the latest 32 direct child references. These are activity
records, not STATE_SNAPSHOT replacements for an application's authored state.
Tool calls use the standard Tool event family; lifecycle uses Run events.
`metadata.berry` records execution identity and native event provenance. Authored
events retain `port.message` provenance and cannot impersonate a native transition.
Provider calls and private Step state remain excluded.

The scoped reader's cursor is an existing execution-journal position. Each read projects up to eight
journal commits; consumers keep a cursor per execution, deduplicate stable IDs
and follow recorded child references. Each displayed value is bounded to 64 KiB;
call arguments share 128 KiB per step. `metadata.berry.arguments/result` and
activity evidence distinguish complete text projections from incomplete previews
with retained Content references. An incomplete preview is never a replacement
for an actual Tool input. Authored application events keep the existing 1 MiB
event limit. These preview bounds apply only to attached observation; the owner
endpoint retains complete Tool arguments/results within its existing event
allowance. This transport adds no execution registry or domain evaluator.

## Verification

`tests/ag-ui.test.ts`: official HttpAgent, tool/text/result events, preserved
input/state, same-run replay across restart, input conflict, grant/authentication
refusals, disconnect and explicit cancellation. Existing HTTP lifecycle tests
cover resource cleanup and slow connections.

Primary protocol references: [architecture](https://docs.ag-ui.com/concepts/architecture),
[events](https://docs.ag-ui.com/concepts/events),
[official HttpAgent](https://docs.ag-ui.com/sdk/js/client/http-agent).
