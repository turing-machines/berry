# Machine server

Status: local HTTP server implemented; lifecycle, process recovery and one paid
model task verified.
Date: 2026-09-25.

The server owns one running Machine and its HTTP listener. Composition supplies
the selected assembly, credentials and physical resources. HTTP does not own a
second execution state, scheduler, message log or model loop. The server calls
the public Machine methods; provider and routine details remain outside it.

## Names and transport

MCP uses "Streamable HTTP" and "Server-Sent Events" and states:
"Disconnection SHOULD NOT be interpreted as the client cancelling its request."
[MCP transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports).
The HTML standard defines the SSE `id`, `data` and `Last-Event-ID` fields.
[Server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html).
Node's HTTP API supplies the listener and response backpressure; a false return
from `write` requires waiting for `drain`.
[Node HTTP](https://nodejs.org/docs/latest-v24.x/api/http.html).
These primary sources were checked on 2026-09-25. The endpoints below expose
Berry's existing execution and port vocabulary, not MCP or A2A wire compatibility.
`requestId` is the ordinary request-identity term for the start receipt; an A2A
message identifier or JSON-RPC correlation ID alone does not establish its
idempotency guarantee.

## Admission and ownership

The first listener binds only to `127.0.0.1`. Every data request requires the
host-supplied bearer token (at least 32 visible ASCII characters). The token
grants trusted-owner access to this one machine, including its recorded values.
It is never stored in history or printed. Host headers must name this listener;
browser Origin headers must match the optional, exact `clientOrigin`. The CLI
host accepts it as `BERRY_CLIENT_ORIGIN`; the desktop host supplies its packaged
renderer origin. Without configuration, origins remain rejected. An allowed
origin receives narrowly scoped CORS headers. OPTIONS permits only GET/POST
with Authorization, Content-Type and Last-Event-ID; it performs no machine
operation and requires no bearer token. Actual requests still require the token.
There is no wildcard origin, cookie authentication, multi-user authorization,
remote listener, TLS termination or reverse-proxy trust configuration in this slice.

The host fixes startup resources and execution allowances; installed exports
retain their accepted permissions. A client can open a conversation-capable
startup entry or installed export; it cannot select private bindings, widen
grants, change deadlines or configure a workspace. HTTP JSON
bodies are limited to 8 MiB, including chunked bodies, with a 15-second receive
bound. The listener allows 32 connections, 100 requests per socket, 8 KiB headers
and 10 seconds for headers. A blocked response write has 10 seconds to drain.
Content is the existing
JSON/[media](MEDIA.md) representation, not another upload protocol.

Machine mutations return asynchronous durable receipts. The server awaits them
before responding; reads observe the latest published projection while SQLite
runs in its own worker. Input waiting and external Tools do not hold the storage
admission queue. Overload can reject admission; an uncertain storage write makes
the machine unavailable and stops its host. This preserves one recording path
for HTTP, native routines and development Tools. See
[History](HISTORY.md#7-implemented-initial-format) and the bounded
[storage stress test](STORAGE_PERFORMANCE.md).

## HTTP API

All path identifiers are encoded as one URL segment with `encodeURIComponent`.
Successful JSON responses and SSE pages use `Cache-Control: no-store`.

| Method and path | Request | Response |
|---|---|---|
| `GET /machine` | — | Machine ID, generation, revision, reset availability, startup entry/optional execution ID, and agents with availability, optional reason, conversation eligibility and current execution IDs. |
| `POST /agents/{target}/open` | `{}` | HTTP 202 with `{machineId, executionId}` for the entry's existing conversation or newly accepted idle root. |
| `POST /reset` | `{generation}` | HTTP 202 after persisting reset intent, only when host composition supplies reset. See [Reset](RESET.md). |
| `POST /executions` | `{requestId, input?}` | HTTP 202 with `{machineId, executionId}` after durable acceptance. |
| `GET /executions/{id}` | — | The existing execution view, including terminal outcome. |
| `POST /executions/{id}/cancel` | `{}` | The resulting execution view. |
| `POST /executions/{id}/resume` | `{}` | HTTP 202 with the single recorded successor `{machineId, executionId}`. |
| `GET /calls` | — | Unresolved attempts: execution ID, recorded call, and local `inFlight` observation. |
| `POST /calls/{id}/reconcile` | `{reason}` | Remaining unresolved attempts after durable owner reconciliation. |
| `GET /values/{address}` | — | One addressed JSON value. |
| `POST /ports/{id}/messages` | `{messages: [{id, content}, ...]}` | Accepted `sequences`, in submission order. |
| `GET /ports/{id}?after=0&limit=64` | — | The existing bounded port page. |
| `GET /ports/{id}/events?after=0&limit=64` | Optional `Last-Event-ID` | SSE pages from `Machine.subscribe`. |

The agent listing is derived from the configured startup entry, assembly exports, and accepted
installation exports, with metadata from their Targets. Native `conversation`
metadata comes from the existing routine parameter; generic HTTP never parses
native sources. Finite exports remain listed without conversation support.
Unavailable installations retain recorded names and interface metadata, with
`available: false` and a reason; opening or resuming them returns HTTP 409.
Private routines and attached child executions are outside the open/resume
surface. Continuation uses the selected export's accepted grants and host limits.

Call reconciliation uses the same trusted-owner bearer authority. It is not
registered as an agent Tool. It releases accounting after an explicit owner
decision without resubmitting an external action or replacing an accepted outcome.
Conflicting decisions or known local work are rejected. See
[Tools](TOOLS.md#recorded-events-and-outcomes) for the external-operation checks
the owner must perform first.

Opening is an explicit user action. A deterministic start receipt for that entry
prevents duplicate roots after lost acknowledgements; subsequent opens follow
recorded successors even after termination. Opening never resumes terminal work
or renews a deadline. The next explicit message uses the ordinary resume operation.
Different entries have independent conversation chains. The initial client opens
one continuing chain per entry; this is a client policy, not a new core limit on
the number of executions or a role-specific development conversation.

SSE `data` is exactly one JSON port page; `id` is its cursor. A supplied
`Last-Event-ID` selects the same `after` position. If both are supplied they must
agree. Cursors are scoped to the endpoint in the URL. The initial snapshot can
be empty. Completion is the page's existing Outcome; the last page closes the
stream after all retained records are delivered. A final page can reuse the
previous cursor because completion is not a new port record.

The server waits for response backpressure before pulling another page. A
disconnected or stalled observer releases its subscription without cancelling
the computation. Stream failure closes the connection without fabricating a
terminal outcome. Reconnecting reads the same journal. Clients stop reconnecting
after receiving a terminal page and save cursors only after processing pages.

## Optional host resources

Composition may supply named `Resource` objects with `read`, `send` and
`subscribe` operations. These are host resources, not executions or replayable
ports. The server knows their names and transport contract, not page selectors
or provider protocols. `GET /machine` lists installed resource names.

- `GET /resources/{name}` reads the current observation.
- `POST /resources/{name}` submits a resource-specific JSON command once.
- `GET /resources/{name}/events` streams transient JSON SSE observations without
  IDs or replay cursors. `Last-Event-ID` is rejected.

All three inherit bearer, origin, host, body-size and connection checks. A single
observation is bounded to 2 MiB; the server waits for backpressure with the same
10-second drain bound. Resource owners bound their buffers and release observers
on disconnect. Commands are not automatically retried, journaled, or given
execution guarantees. The first resource is the [browser view](BROWSER.md),
which owns its own action timeout and latest-frame buffer. Resource lifetime is
owned by host composition and ends after server shutdown.
Resources are explicitly supplied by the host, independently of the entry
routine's Tool grants. The bearer token is trusted-owner access; agents receive
their declared Tools, not this owner credential.

Errors use `{error: string}`. Invalid HTTP input is 400, missing/invalid token
401, rejected host/origin 403, missing endpoint/execution/value 404, rejected
machine operation (including conflicting identity) 409, oversized body 413,
unsupported content type 415, and a stopping/faulted server 503. Provider
failures remain execution Outcomes, not fabricated HTTP success results.

## Start receipts

Resume is available only for the configured entry with a binding-supplied state
continuation procedure. The server explicitly selects the host's current entry
binding and grants, and supplies fresh limits. The binding must reject incompatible
retained state; the predecessor's target and permissions remain unchanged in history.
Retries converge on one successor; no external effect repeats as part of resume.
`GET /machine` follows recorded continuation links to the current execution.
Clients replay that chain as one transcript. This does not resume an external
Tool session or reset the predecessor's terminal outcome.

`Machine.start` accepts an optional `requestId`, recorded atomically in the root
`execution.started` event. HTTP requires it. It is machine-scoped, uses one to
128 ASCII letters, digits, dots, underscores, colons or hyphens, and identifies
the intended start independently of equal input values. Its disposable index
is reconstructed from that same journal; there is no separate server database.

A repeated ID with the same pinned target, input, permissions and call/step/
concurrency allowances returns the existing execution ID without committing or
dispatching again. A conflicting request fails. The first accepted deadline is
authoritative: retransmission neither extends it nor replaces an expired or
completed execution. The newly calculated absolute deadline on a retry is ignored.
Changed assembly bindings or allowances cannot rebind a receipt. A new intended
execution needs a new request ID. Starts without request IDs remain distinct.

An uncertain storage append stops the live machine. After reopening, the receipt
either exists with its execution or neither was accepted. HTTP acknowledgement
can be lost after acceptance; retrying the ID recovers the recorded execution.
This guarantees one local start, not exactly-once external execution or billing.

## Startup, shutdown and recovery

Composition loads the assembly and checks every active binding before listening
or running work. One background task drives existing `Machine.run` reconciliation;
it is independent of client requests and observers. All accepted roots progress
through the same Control. The server itself resumes accepted unfinished work.
Host composition applies an assembly's explicit `startup: true` policy before
listening. Continuing conversations retain their latest execution even after
termination, awaiting an explicit send before resuming. Finite entries reuse an
unfinished unexpired startup execution or create a fresh root. The default is
the [personal assistant](ASSISTANT.md). Its execution ID is
supplied to the server and exposed in `GET /machine`. Additional roots require
explicit POSTs; direct Machine/history inspection never boots an entry.

Shutdown stops network admission, releases observers, closes the machine and
then lets the host dispose its resources. Closing the server does not cancel
recorded tasks. A reopened native continuation resumes; an externally dispatched
call without a recorded result becomes `unknown` under the existing recovery
contract. A storage/run failure stops service and requires reopening.

## Verification

1. Lost start acknowledgements and duplicate HTTP requests yield one execution
   and one dispatch; changed input conflicts, including after process restart.
2. A client receives output, disconnects, then resumes from a cursor while work
   continues. New text/media input, cancellation and terminal pages use existing
   port semantics.
3. Kill the server after an accepted native question; reopen and answer once.
   Kill it after external progress; reopen with `unknown` and no repeated effect.
4. Authentication, invalid origin/host, malformed/oversized bodies, changed
   assembly, slow observers and server shutdown cannot bypass machine admission.
5. Read SQLite independently and run one paid model task through the HTTP API.

[Start receipt tests](../tests/start-receipts.test.ts) inject failure before append
and after commit with a lost acknowledgement. [HTTP tests](../tests/server.test.ts)
cover concurrent duplicate starts, media input, cursor reconnect, cancellation,
access checks, malformed/chunked oversized bodies, failed storage and stalled
sockets. The stalled-socket witness sends a 12 MiB page to a paused reader and
verifies the transfer is cut off while computation remains completed.
[Process tests](../tests/server-process.test.ts) kill real server processes,
reopen the same SQLite file, inspect its records independently and verify native
continuation versus external uncertainty. They also run the composition entrypoint
and reject changed active grants before listening or changing history.

`npm run test:server` is a separate, paid, bounded acceptance task. On 2026-09-25,
OpenRouter generation received a chart over HTTP, identified the blue tallest
bar and called the real word-count Tool once, returning 3. Two provider requests
returned HTTP 200. Nine output fragments crossed SSE, including an observer
disconnect and cursor reconnect. Reopening retained the same receipt and outcome
without another append or inference. The report, pages and SQLite file are at
`/tmp/berry-server-live-rvvGMK/`. This is evidence for that task, not a throughput
or broad model-quality benchmark.

The transport is [server/http.ts](../server/http.ts). Process startup and host
cleanup live in [composition/serve.ts](../composition/serve.ts), separately from
the user-facing clients in `clients/`.

At completion of this stage, `npm run check` passed all 198 tests and checked
50 production source files for dependency boundaries and cycles. Local links
in edited documents and diff whitespace were checked separately.
