# Storage performance and scaling boundaries

Date: 2026-09-26. Status: asynchronous persistence implemented and a bounded
local stress workload verified. The governing recording contract is
[History](HISTORY.md#7-implemented-initial-format).

## Decision and ownership

Keep immutable graph memory and its v1 encoding independent of physical storage.
History serializes admission through acknowledgement and publication. FileStore
owns a persistent worker; the worker alone owns the SQLite connection. Control
owns call scheduling and concurrency. Accepted reads use the current memory
projection. Streaming producers await their publication receipts before reading
more output. These are separate responsibilities, with one durable acceptance path.

The database retains its current schema, exclusive writer ownership,
`journal_mode=DELETE`, and `synchronous=EXTRA`. Moving database calls to another
thread changes placement, not the durability promise or content format.
The purpose is to remove disk waits from the server and scheduler event loop.
This does not increase the physical disk's capacity or introduce multiple writers.

Node documents `DatabaseSync` as executing synchronously and supplies the
`Worker` boundary for a separate JavaScript thread.
[SQLite API](https://github.com/nodejs/node/blob/v24.21.0/doc/api/sqlite.md),
[Worker threads](https://nodejs.org/docs/latest-v24.x/api/worker_threads.html).
SQLite WAL can allow concurrent readers and a writer but still has one writer.
Our interpretation: WAL is a separate storage optimization, not a substitute for
asynchronous admission. [SQLite WAL](https://sqlite.org/wal.html#concurrency).

## Reproducible workload

```sh
npm run test:storage:stress
npm run test:storage:stress -- --main-thread
```

Run the commands sequentially, without the test suite or builds competing for
the disk. Both use disposable directories and the same SQLite engine/settings.
The second command is a benchmark-only reference that calls the engine on the
main thread through the asynchronous Store interface. Production composition
always uses FileStore and its worker; there is no synchronous fallback.

The [script](../scripts/storage-stress.ts) submits 50 root executions, each with
40 Tool calls. Eight HTTP request producers stay within the existing 32-connection
listener limit. Control permits up to 16 physical calls globally and four per
root. Each Tool waits 2 ms, publishes 512 bytes of progress through its call port
and explicitly forwards that output to its caller, then returns its indexed result.
An independent HTTP observer repeatedly requests machine metadata. The workload
has a 60-second execution bound and uses no model or external service.

Assertions check distinct start receipts, 2,000 distinct effects, ordered results,
complete port sequences, terminal executions, and observed concurrent calls
within the machine limit. After close, the script reconstructs History and
Control, compares the complete exported bundle byte for byte, and pumps recovery
to establish that accepted effects are not repeated. It reports append durations,
HTTP latency, event-loop delay, sampled admission depth, memory and replay time.

## Observed local results

Sequential runs on Node 24.21.0, Linux x64 under WSL2
`6.6.87.2-microsoft-standard-WSL2`, on 2026-09-26:

| Measurement | SQLite worker | Main-thread reference |
|---|---:|---:|
| Successful Tool effects | 2,000 | 2,000 |
| Execution time | 33.185 s | 30.037 s |
| Accepted commits | 6,150 | 6,600 |
| Commits per second | 185 | 220 |
| Append p50 / p95 | 3.21 / 9.31 ms | 2.85 / 4.90 ms |
| HTTP samples | 3,075 | 69 |
| HTTP p95 / p99 | 0.99 / 2.38 ms | 420.26 / 639.31 ms |
| Event-loop delay p99 | 7.09 ms | 447.48 ms |
| Peak active Tools | 2 | 16 |
| Sampled admission peak | 12 | 0 |
| Heap / process RSS after execution | 79 / 299 MiB | 67 / 281 MiB |
| Database bytes after close | 5,275,648 | 5,533,696 |
| Reopen and reconstruct | 6.979 s | 7.553 s |
| Recovery | Identical bundle, no repeated effects | Identical bundle, no repeated effects |

This is evidence of responsiveness under this workload, not higher write
throughput. The reference completed somewhat faster while blocking HTTP and
timers for hundreds of milliseconds. Asynchronous acknowledgement adds scheduling
and message-transfer costs. Commit counts differ because result arrival affects
how many results a step consumes together. Neither run establishes a general
throughput ranking from one sample.

The 2 ms Tool is deliberately shorter than durable admission in this environment;
the worker run therefore observed only two active Tools despite a limit of 16.
The main-thread run delays timer delivery and accumulates dispatched work. These
peaks are not a model concurrency benchmark. Admission depth is sampled, so zero
in the reference does not mean that it never queued work. Model fan-out, shared
limits and recovery are separately covered by [routine tests](../tests/routines.test.ts).

The same worker workload also passed using native Windows Node 24.21.0
(`win32 10.0.26200 x64`) against disposable files on the Windows filesystem:
2,000 effects, 6,150 commits in 14.981 seconds (411 commits/s), HTTP p95 0.94 ms
and p99 1.57 ms, append p95 1.69 ms, event-loop delay p99 9.37 ms, and 6.915 seconds
to reopen and reconstruct. The retained bundle was identical and recovery did
not repeat effects. This verifies the worker path on the desktop's target OS;
it is not a packaged UI deployment or a comparison on independent hardware.

## Failure witnesses and remaining limits

[Asynchronous storage tests](../tests/async-storage.test.ts) independently pause
acknowledgement and kill the actual worker before or after commit. They verify
unpublished proposals, bounded admission, ordering, cancellation, joined shutdown
and exact recovery of uncertain acceptance. [Storage tests](../tests/storage.test.ts)
interrupt the SQLite engine inside its transaction, including actual dirty-page
spill. These establish tested process/worker failure behavior, not power-loss
durability on every device.

An independent mutation check in a disposable copy published prepared memory
before the storage acknowledgement. The delayed-storage witness failed at its
assertion that the unacknowledged value was unavailable. The working source
retains publication after acknowledgement.

The measured constraints make the next optimizations concrete:

- Durable append remains serial and dominated by local storage latency. Compare
  WAL with full synchronization or bounded group commit only with equivalent
  crash witnesses. Never acknowledge a merely buffered append. Group commit
  would need an explicit preparation/publication contract; it is not implemented.
- Startup reads bounded pages, but the complete retained graph and execution
  projections still occupy memory. Replay and canonical encoding use the main
  thread; the measured seven-second reconstruction is a separate scaling limit.
  Recovery checkpoints, retained-data policy and large-object storage remain open.
- One machine still has one writer and one local authoritative database.
  Multiple writers, partitioning, remote storage, multi-user authorization and
  multi-machine consistency require their own contracts and witnesses. The
  asynchronous Store boundary permits another adapter without changing routine
  composition or the meaning of durable acceptance; it does not supply those
  distributed guarantees by itself.

Retain this workload as a bounded regression command, not a background benchmark
loop. Re-run it after changes to scheduling, storage, streaming or publication,
and report responsiveness, throughput and correctness separately.
