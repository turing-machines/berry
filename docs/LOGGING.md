# Platform logging

Implemented 2026-10-12. The qualification scope and remaining limits are recorded
below and in `artifacts/platform-logging-2026-10-12/verified.json`.

## Purpose and boundaries

Tests and evaluations now select `debug` by default through their own owners.
`npm test` prints its retained TAP/JSONL directory; qualifications keep it under
their `tests/`. Evaluation evidence includes worker, desktop shell/runtime and
observer logs, including failed-startup collection. See
[the harness guide](../evals/README.md#test-and-evaluation-diagnostics) for
threshold overrides, per-process receipts, bounds and failure interpretation.

Operational diagnostics must explain where platform work spends time, where
capacity is exhausted, why admission or an operation fails, whether an external
outcome is uncertain, and which installed artifact produced the observation.
History remains the authority for accepted execution, State for selections and
Usage for financial evidence. Logging cannot grant authority, dispatch work,
change retry decisions, settle a charge or repair a failed operation.

The implementation uses one portable structured record and explicitly composed
loggers. Physical output belongs to host adapters. There is no global mutable
logger, log database, second execution event bus, or automatic remote upload.
The naming and design evidence is in [the research](LOGGING_RESEARCH_2026_10_12.md).

A refused Control step emits `step.admission` at `warn`, including its execution,
root, Target, revision and phase (`proposal` or `output`). An unresolved content
reference adds `reason: unresolved-content-reference` and the exact `valueId`.
This distinguishes a successful model/Tool batch followed by a storage-admission
refusal from a provider failure at the ordinary `info` threshold. The referenced
value and exception message remain outside diagnostic logs.

## Contract

- Records contain a schema version, UTC timestamp, severity text and number,
  static event name, subsystem scope and bounded scalar attributes. Severity
  numbers follow OpenTelemetry's first value in each severity range. Native
  execution/call identities remain native attributes, never invented trace IDs.
- Operation durations use a monotonic clock. Queue wait, operation duration,
  provider time, recovery and total request lifetime are separate observations.
  Historical replay cannot manufacture new successful operations or timings.
- Diagnostics select metadata explicitly. Never pass arbitrary objects, request
  bodies, prompts, output text, arguments, headers, URLs, query strings,
  credentials, filesystem paths, error messages or stacks. Unknown fields are
  rejected. Diagnostic detail does not widen access to authoritative records.
- Each subsystem has a configurable threshold. Disabled events do not evaluate
  lazy attributes. Default operational events must be sufficient to investigate
  a failure without having enabled verbose tracing beforehand.
- Records, queues, files, generations and aggregation cardinality have explicit
  finite bounds. Output cannot apply backpressure to admitted platform work.
  Dropped records and sink failures are counted and observable. A saturated or
  failed sink cannot throw into an observed operation or change its result.
- The host owns opening, periodic process measurements and bounded shutdown.
  Normal restart appends/rotates diagnostic files; Reset does not erase them.
  Different processes cannot rotate the same file. Logs are private host data.
- Diagnostic logs are best effort: shutdown may report incomplete flush, and
  forced termination can lose queued records. No claim of crash durability or
  complete audit history follows from successful logging.

## Required coverage and verification

| Boundary | Required observations | Acceptance evidence |
| --- | --- | --- |
| Process/desktop | Start, ready, shutdown, unexpected exit, artifact/run identity, CPU/RSS/event-loop delay | Isolated process and actual packaged Windows journey |
| Control | Admission, execution/call linkage, dispatch, retry/recovery, cancellation/deadline/unknown/completion, capacity | Concurrent execution, retry and cancellation tests; no replay duplicates |
| History/storage | Restoration, queue delay, durable append, read/cache behavior, capacity and uncertain IO | Real SQLite and injected storage failures, identical History with logging off/on |
| Models/Usage | Provider operation, latency, first output where observable, token usage, reservation/settlement uncertainty | Controlled providers and original Usage preservation; no paid inference required |
| Components/services/schedules | Open/close/reconcile, unavailable resources, scheduled dispatch and failures | Lifecycle and recovery tests through existing owners |
| HTTP/stream/client | Admission refusal, static route, response status/lifetime, disconnect/reconnect, UI projection/render failure | HTTP/SSE/privacy tests and desktop client journey |
| Cloud | Request/admission/provider/database/host lifecycle within existing Cloud boundaries | Isolated Cloud tests, independently qualified repository source |
| Operator analysis | Filtering, operation counts, failures/unknowns, duration distribution, losses and original artifact identity | Deterministic sample analysis and bounded overhead experiment |

Completion requires coverage of these boundaries, privacy and overload fault
witnesses, both typechecks, architecture checks, a final full regression check,
maintained packaged acceptance cases, final desktop distribution rebuild and
authorized delivery with installed/running artifact verification. Failed checks
remain evidence. A green logger unit test does not establish platform coverage.

## Current operator interface

The client emits `ui.response` when an inline response first reaches preview,
publication or unavailability, and on a refused projection. It records the
original execution/record identity, publication revision when available, phase
and projection request duration. This duration is not model latency or proof of
browser paint. Combine it with the original model Call events to distinguish
streamed UI from a publication Tool followed by another generation. UI documents,
field values and diagnostic text are excluded. Projection follows changed
response content with one request at a time; an unchanged stream is not polled.

`BERRY_LOG=info,history=debug,http=debug` selects the default threshold and exact
subsystem overrides. Valid levels are `trace`, `debug`, `info`, `warn`, `error`,
`fatal` and `off`. Invalid configuration is refused. Host configuration is not
added to the environment of authored programs.

The machine server writes structured diagnostics to stderr; stdout retains its
ready descriptor. `BERRY_LOG_FILE` additionally selects a private rotating file.
The desktop runtime uses `<profile>/machine/logs/runtime.jsonl`. File retention is
8 MiB plus three generations; at the `trace` level, which writes far more, it is
8 MiB plus sixteen generations so a long diagnosed run keeps its beginning. An empty adjacent SQLite lock supplies OS-released
writer exclusion; it contains no log records. Each output queue is at most 1 MiB
and one record at most 8 KiB; a quarter of each queue is reserved for warnings
and above. A critical-event flood can still exhaust that reserve. A normal close has a two-second drain allowance;
successful drain alone is not a filesystem durability assertion.

Every 30 seconds and during normal shutdown the host samples CPU, RSS, heap and
event-loop delay and reports output/producer counters. Operation histograms have
at most 128 categories. Queue wait and operation duration have separate phases;
HTTP summaries retain the authored route category. Percentiles are upper bucket
bounds, not exact quantiles. An omitted bound with `overflow > 0` means the
percentile exceeds 60 seconds. Summaries are cumulative for one process run.
Sampling filtered detail uses metadata the operation has already computed;
disabled lazy producers remain unevaluated and `off` disables measurement.

Read files from one destination in chronological order:

```sh
node scripts/logs.ts runtime.jsonl.3 runtime.jsonl.2 runtime.jsonl.1 runtime.jsonl
node scripts/logs.ts --execution machine-id/execution/42 runtime.jsonl
```

Supply only existing files. Analysis is bounded to 32 files/256 MiB; oversized
lines and partial tails are counted without echoing their contents. It keeps the
latest cumulative summary per run/category/phase/route instead of adding repeated
snapshots. Non-increasing sequence numbers are counted and omitted: use these
counts to detect duplicate inputs or incorrect file ordering. Execution filtering
does not include process-wide measurements that have no execution identity.

The packaged Windows shell passes the deployment-manifest hash to its runtime.
This identifies the deployment receipt; it does not perform another filesystem
integrity scan. Development and other platform artifacts may lack that field.
Older `backend-error.json` emergency output and Chromium's own log remain separate
private diagnostics; they are not certified by the structured-record allowlist.

The desktop shell writes `<profile>/logs/desktop.jsonl` with the same retention.
Its authenticated top-level renderer forwards bounded records through a diagnostic
IPC capability, preserving each document's run and sequence. The shell adds the
artifact identity. The client has a 256 KiB queue; shell admission is limited to
128 records per view per second, with a suppression observation. Browser and
Android clients write the same structured records to their local console. No
client diagnostics are uploaded. Document exit is best effort and cannot promise
a flush after process loss. Desktop `BERRY_LOG` also selects renderer thresholds.

Client HTTP observations use only static endpoint categories. The server creates
an independent request UUID and exposes it in `X-Berry-Request-Id`; client and
server records can be joined when the response arrives. Header latency is named
`request.headers`; it is not body-consumption or inference latency. Stream closure,
protocol failure, connection retry and root rendering failures are separate
observations. A lost response may have no correlating client record. Program
proposal duration excludes later acceptance; resumed asynchronous proposals are
not measured as another computation. Model `model.first-output` measures the
first confirmed Port emission in that observation/attempt. It is neither a
provider's first-token measurement nor proof of a new emission during recovery.

The independent Cloud repository consumes `@berry/logging` as a pinned local
archive, built through `npm run logging:build -- <new-output-directory>`. The
archive contains compiled copies of the same four identified sources, declaration
files and their hashes. Cloud imports the package contract; it never imports
parent internals or maintains a second logger. Its database, gateway, recovery
and host observations preserve their original state/effect owners. Existing
`cloud.performance` output remains the monitoring contract, separate from these
diagnostic records. See Cloud's `docs/LOGGING.md` for its composed process scopes.

`evals/suites/logging.json` owns focused checks, an isolated SQLite overhead
experiment, an actual packaged Windows logging/restart journey and the desktop
smoke journey. The first overhead experiment contains five interleaved samples
per level. All 15 original SQLite contents match. Work medians were 1171.77 ms
(`off`), 1248.68 ms (`info`) and 1301.80 ms (`debug`), with no sampled output loss.
Shared host contention, cache effects and the finite workload limit inference;
these measurements do not establish production throughput or worst-case cost.
Original evidence: `artifacts/platform-logging-2026-10-12/overhead-1/`.

## Qualification and limits

Final product source `ed0e6e4f3428c75b7ae8c4b1a9c14559a7f417c995ebbc1d0018766efff452a5`
was captured at base revision `f6ca16c3`. Both typechecks, the 566-file architecture
check, 190 selected tests and all three maintained scenarios pass. The actual
Windows artifact is
`sha256:2326964db5243286400bd48a1f1bd9ace4bda5760083bc5c627dff9e62025f47`;
its 743 packaged host files and complete distribution integrity were verified.
The packaged witness covers two process lifetimes, unchanged machine identity,
private sentinel exclusion, refused diagnostic IPC and real renderer/runtime
records. The analyzer also read all 168 retained runtime records without malformed
or out-of-order records. These are controlled observations, not live provider
quality or a guarantee of complete diagnostics under arbitrary failure.

The additional full regression stage passed 2,124 tests, skipped twelve and failed
one: the harness-discovery fixture parsed a JSONL tail while its controlled peer
was still appending it. Its reader now waits for newline-terminated records while
still rejecting malformed completed rows; all twenty tests in that file pass.
This fixture-only correction does not change the built product. The original
full report remains failed; no single clean full-suite run is claimed. The
preceding native Node SIGSEGV also remains unresolved evidence. Original protocol,
fixture and evaluator failures are retained in `original-failures.json`.

Cloud commit `1ff70010ec07e739c9f4e09d0bae5c6bdf7fb56c` passed its independent full
check: 482 passes and two skips. The shared logging archive's four source hashes
match this product source. Cloud main was fast-forwarded after checks; its local
development watcher restarted with the same profile identity and unchanged saved
state. This does not claim new diagnostics in the development-only entrypoint,
which retains its existing composition. Production account/recovery/controller/
host entrypoints compose the logger. No remote deployment or paid inference was
performed. The existing workload guard refused the Docker build before execution;
container-image packaging remains unqualified and the guard was not bypassed.

The desktop candidate includes all sixteen recorded inputs of the installed
`8bf21a82` UI release and its authority repair. Later independent access-card
edits remain in the main working tree outside this captured qualification.
The delivery receipt distinguishes source, built, installed and running identities
and records preservation of the user's History, grants, settings and credentials.
The first native installer launch inherited npm's altered `PATH`: Docker's
environment-derived driver identity changed, and the two idle conversations
recorded unavailable-binding failures. Restarting with the ordinary Windows
environment restored every original preparation and Tool without re-preparation
or selection changes. Explicit normal continuations restored the same two public
instances with their original grants; the failed segments remain in History.
An installer environment is not an application configuration migration. Preserve
the application's launch environment when using native npm for delivery.

Attachment resolution emits `ui.attachment` with `valueId`, exact byte count,
thumbnail/viewer mode, outcome and monotonic duration. It measures authenticated
retained-byte resolution, not video decoding or paint. Media addresses, filenames
and file contents are never diagnostic fields.
