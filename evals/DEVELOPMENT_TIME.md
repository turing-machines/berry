# Development timing

Measure before selecting an optimization. A command's duration alone does not
explain a coding session: inference, context compaction, tool calls, queueing and
parallel verification have different boundaries.

## Use

```sh
npm run dev:time -- --session current
npm run dev:time -- --session <thread-id> --since 2026-10-14T01:46:36Z --until 2026-10-14T03:03:00Z --receipt /absolute/qualification-directory --output /tmp/berry-development-time/example
```

Each command creates a new directory with `report.json`, `report.md` and
`trace.json`. Open the trace in [Perfetto](https://ui.perfetto.dev). It supports
the standard [Trace Event format](https://perfetto.dev/docs/getting-started/other-formats).
Separate lanes preserve overlapping work without invalid synchronous nesting.
Exports contain timing metadata, identifiers and source paths; they omit prompts,
reasoning, command arguments, tool outputs and credentials.

Codex's existing rollout is the source for turns, commands, compaction and tools.
Check/build stages, test runs and qualification steps additionally capture
begin/end receipts automatically, including failures and cache hits. The shared
recorder writes standard asynchronous Trace Events under
`~/.local/state/berry/development-time`, across linked worktrees. Set
`BERRY_DEVELOPMENT_TIME_ROOT` for an explicit isolated journal or
`BERRY_DEVELOPMENT_TIME=0` to disable it. Journals retain fourteen days and at most
1 MiB per process/day. Unavailable capture warns once and cannot fail the work.
No test result, cache decision or accepted effect is changed by recording.

`CODEX_THREAD_ID` identifies the coding session. The workload's original session
and job IDs join its existing queued/started/finished records; no timing guess
joins another agent's work. Qualification commands pass their recorded parent ID
to child stages. Other harnesses can supply OTLP with their session identifier;
the timing contract is independent of an agent's workflow.

Historical qualifications require explicit `--receipt` selection and expose
that association in the report. A recorded different session is rejected. Older
build logs without an absolute start timestamp cannot provide a precise timeline.
Per-test TAP durations likewise do not imply individual start times.

## Native model transport

Rollout reasoning items are often instantaneous. They cannot measure model
latency. Codex has a native [OpenTelemetry exporter](https://learn.chatgpt.com/docs/config-file/config-advanced).
Install the official local Collector once on the qualified Linux x86_64 host:

```sh
npm run workload -- python3 evals/host/install-development-time.py
```

The installer verifies the pinned official archive, validates the standard
Collector configuration and enables `berry-development-time.service` under the
current user's systemd. OTLP HTTP and health bind to loopback only. Collector
processors retain an attribute allowlist and remove bodies, span event text,
status messages and arbitrary payload fields before writing local OTLP JSON.
Rotation keeps ten 10 MiB backups per incarnation; a fresh systemd invocation
uses new files, preserving its predecessor across restart. There is no remote
backend, Docker dependency or custom receiver. Memory and CPU have a small
observer budget. The existing workload host retains admission ownership.

Codex config is preserved byte-for-byte before an appended OTel table, with a
private backup. A pre-existing different OTel configuration is retained and
requires explicit integration instead of silent replacement. New Codex processes
use native export. Already running processes are not restarted, so their missing
historical model intervals remain missing. Configuration validation makes no
model request. The controlled native witness exercises the actual CLI and
Collector against one loopback provider refusal, with no paid inference:

```sh
npm run workload -- node evals/fixtures/development-time-native.ts /tmp/berry-development-time/native
npm run workload -- node evals/fixtures/development-time-native.ts /tmp/berry-development-time/stream stream
npm run workload -- node evals/fixtures/development-time-native.ts /tmp/berry-development-time/truncated truncated
npm run workload -- node evals/fixtures/development-time-native.ts /tmp/berry-development-time/websocket websocket
npm run workload -- node evals/fixtures/development-time-native.ts /tmp/berry-development-time/websocket-failure websocket-truncated app-server
```

The stream witness uses SDK-typed Responses events with deliberate waits before
headers, first text, subsequent text and completion. It compares their wall-time
union with the original provider request window. The truncated SSE control fails
without another submission. The WebSocket witness acknowledges the documented
`generate: false` warmup separately from generation. On a truncated WebSocket,
Codex 0.162.1 falls back once to HTTP even when SSE retries are disabled; both
original request windows remain evidence. The persistent native app-server
witness records a failed turn separately from normal process shutdown.

Native per-event logs alone can miss the final wait before a premature EOF.
Standalone `codex exec` can exit after failure without exporting its enclosing
model span. That missing time stays unmeasured. An exported `codex.sampling` or
standard GenAI model-operation span supplies its own complete interval; the
persistent app-server failure witness captures both request windows. Native
events without durations remain visible as timestamp markers and do not increase
measured coverage. These controls prove timing and outcome handling, not external
model quality or complete coverage of every failing CLI process.

Session attribution uses explicit conversation identifiers, including standard
`gen_ai.conversation.id`, or the nearest recorded parent span with such an
identifier. Input order does not matter. Ordinary numeric OTel `thread.id` is a
process thread, not a conversation. Foreign owners, missing ancestors and cycles
never acquire a session by time proximity or trace membership alone. See the
official [WebSocket protocol](https://developers.openai.com/api/docs/guides/websocket-mode)
and [native app-server interface](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server).

## Accounting

Active wall time is the **union** of observed turn intervals. Idle time between
turns is excluded. Measured time is the union of observed operation intervals
inside those turns. Category wall totals can overlap and must not be summed.
Cumulative duration remains separately named. Recorded child intervals subtract
by union from their parent's self time; containment alone never invents a parent.
Native scope containers remain visible without increasing measured coverage.
Aborted turns keep their recorded end. A missing terminal event is marked unknown
at its last observation before another turn, rather than stretching across all
later work. `uncertainTurns` makes this historical coverage limitation explicit.

Unattributed time is visible and is **not** relabeled as thinking or inference.
`model-transport` uses native API/SSE/WebSocket duration evidence and includes
network and provider waiting, not GPU inference alone. Live/open segments end at
the report's observation ceiling and keep their open status. A malformed final
line is counted, not silently converted into a successful operation. Wall-clock
timestamps align sources; monotonic duration is retained independently by the
recorder. Native log durations can be anchored to their OTLP observation timestamp
when no event timestamp is emitted; each segment discloses that field. No
critical-path or causal claim follows from overlap alone.

Read a report's source paths, observation ceiling, malformed count and native
OTel coverage before comparing two runs. An old agent/tooling process does not
gain new instrumentation just because main was updated.
