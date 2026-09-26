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

After the archive/snapshot changes below, the same WSL worker workload passed
again: 2,000 effects and 6,150 commits in 26.282 seconds, HTTP p95/p99
1.01/1.69 ms, event-loop p99 6.58 ms, and 4.000 seconds to reconstruct History
and Control. Exported bytes remained identical on reopen, with zero repeated
effects. This is another single local observation, not a throughput guarantee.
The archive changes have not been re-measured on native Windows.

## Accumulated history and archive transport

```sh
npm run test:history:stress
npm run test:history:stress -- --read /tmp/berry-history-stress-<reported-directory>
```

[History stress](../scripts/history-stress.ts) creates 128 and 1,280 completed
executions, each retaining a distinct 64 KiB document and one acknowledged Tool
effect. There are 641 and 6,401 commits. Seed, reopen/buffered export, streamed
export, and restoration run sequentially in separate processes, each with a
`--max-old-space-size=512` and a 180-second process deadline. Heap is not total RSS:
buffers, worker storage and the runtime also use memory. The script retains its
disposable fixture directory for an identical-file comparison; remove that
reported directory after inspection. It never reads the user's machine file.

The pre-change baseline at `e80d3c35` and the first streamed implementation were measured
on the same files under Node 24.21.0 on WSL2, on 2026-09-26. These are individual
runs, not statistically established latency or memory guarantees.

| Measurement | Baseline, 8 MiB input | Baseline, 80 MiB input | Final stream, 8 MiB input | Final stream, 80 MiB input |
| --- | ---: | ---: | ---: | ---: |
| Database bytes | 8,925,184 | 89,153,536 | same | same |
| Open History / reconstruct Control | 180 / 44 ms | 1,006 / 354 ms | 145 / 57 ms | 781 / 235 ms |
| Retained main-thread heap after GC | 19.5 MiB | 101.1 MiB | 19.1 MiB | 95.8 MiB |
| Export outcome | 8,789,533 bytes | Rejected after allocation | 8,789,533 bytes | 87,919,510 bytes |
| Export duration | 26 ms | 279 ms, failed | 40 ms, including file write | 347 ms, including file write |
| Process peak RSS through reopen/export | 236 MiB | 684 MiB | 221 MiB | 381 MiB |

The final streamed run explicitly allows 128 MiB; the default 64 MiB budget
still rejects the larger archive. Its bounded byte-array attempt now peaks at
427 MiB RSS instead of 684 MiB. Peak RSS is for the whole child process, including
opening and verification, not an isolated export allocation measurement.
The streaming path adds roughly 14 MiB RSS between its before/after samples for
the large fixture; such samples do not capture every transient allocation.

The small archive's SHA-256 is identical before and after the implementation
change. Both sizes restore into empty SQLite files through `compose` and then
produce exactly the same bundle hash and execution projections. Calling every
completed execution produces no new commits or dispatches. Restoration took
373 ms / 2,513 ms; process peak RSS was 315 / 797 MiB. An intermediate full-copy
restorer exhausted the same 512 MiB heap bound on the large archive. Sharing
validated immutable values and releasing preflight state removed that failure.

The encoding is unchanged. `Memory.closure` now visits incrementally with a
value bound; one chunk encoder supplies buffered and streamed exports and checks
bytes before emission. CLI file publication uses Node's `pipeline`, whose
documentation describes "handling of backpressure", followed by an exclusive
link of the completed staged file. [Node 24 streams](https://raw.githubusercontent.com/nodejs/node/v24.21.0/doc/api/stream.md).
Import compares canonical chunks without building a second complete JSON
string. History reuses Memory's validated snapshots instead of maintaining a
second copy of each commit or re-parsing imported values.

In that first streamed implementation, the graph and execution projections
remained resident, import/restoration held whole archives and record batches,
and synchronous Control replay produced a 239 ms event-loop pause in the large
stream run. The following change addresses retained ordinary payloads.
First-class binary assets remain step 6 of the
[foundation plan](FOUNDATION_REVIEW.md#order-of-work-and-completion-witnesses).

## Content read on demand

History now indexes accepted addresses, containing record sequences and explicit
edges. Opening validates every record and releases ordinary payloads; later reads
fetch one canonical value through the storage worker and verify its hash.
An 8 MiB / 1,024-entry LRU cache retains recently used payloads;
oversized individual values are served uncached. It is separate from the index
and from SQLite's page cache. One existing journal table remains authoritative.
The [History contract](HISTORY.md#7-implemented-initial-format) specifies
admission, read bounds and reset/close behavior.

The initial demand-read implementation returned a complete record on a cache
miss. It was measured sequentially on the same 128/1,280-execution SQLite files
as above, using the same Node/WSL host and 512 MiB heap allowance:

| Measurement | Before, 8 MiB input | Before, 80 MiB input | Demand reads, 8 MiB input | Demand reads, 80 MiB input |
| --- | ---: | ---: | ---: | ---: |
| Open History / reconstruct Control | 145 / 57 ms | 781 / 235 ms | 152 / 54 ms | 871 / 527 ms |
| Retained main-thread heap after GC | 19.1 MiB | 95.8 MiB | 11.3 MiB | 16.7 MiB |
| Stream export, including file write | 40 ms | 347 ms | 128 ms | 1,285 ms |
| Process peak RSS through reopen/export | 221 MiB | 381 MiB | 193 MiB | 301 MiB |
| Maximum observed event-loop delay | 58 ms | 239 ms | 13 ms | 32 ms |
| Archive restoration | 373 ms | 2,513 ms | 523 ms | 3,925 ms |
| Process peak RSS through restoration/re-export | 315 MiB | 797 MiB | 313 MiB | 758 MiB |

The larger stream still contains 87,919,510 bytes with SHA-256
`2b23c3d11fea39031a27539c13dee08770520c0f22628aba9dab417d392d4cdb`;
the smaller contains 8,789,533 bytes with SHA-256
`71b8d18cde6bac2ca956988c1130a4a0d678732b637783da2317da02bc7d2cc9`.
Both match the preceding implementation exactly, restore identical execution
projections and produce no new effects or commits for completed work. The default
64 MiB buffered export still rejects the larger archive.

This trades IO and decoding time for reduced retained payload memory. Returning
complete records exposed the packed-closure cost addressed below.
Startup still scans all bytes, and commit metadata,
edges, execution views and hydrated outcomes remain resident. Large outcomes or
individual records can therefore still require substantial memory. Import still
holds the complete archive and record batches. These are single local runs,
not statistical guarantees or evidence of bounded total memory.

The separate 50-session / 2,000-Tool stress completed in 28.052 seconds with
6,150 commits, HTTP p95/p99 1.16/1.95 ms, event-loop p99 6.58 ms and 4.650 seconds
to reopen. Bundle equality and absence of repeated effects passed. Its configured
concurrency was 16, but the observed peak was two simultaneous short Tools; this
is a contention/response-time witness, not saturation at 16 active model calls.

Independent mutations in an isolated copy removed cache eviction, removed cold
value hash verification, and eagerly hydrated execution inputs during replay.
The targeted [demand-read witnesses](../tests/demand-storage.test.ts) failed for
each mutation. The working implementation keeps all three guarantees.
The completed change passed `npm run check`: both TypeScript projects, the
100-file dependency/ownership check and all 324 tests. Native Windows packaging
and measurement were not repeated for this storage change; the shared client
diff only updates type aliases for asynchronous reads, without changing its wire
format or rendered screens.

## Packed closures and point reads

```sh
npm run test:history:packed
npm run test:history:packed -- --read /tmp/berry-packed-history-<reported-directory>
```

[Packed-history stress](../scripts/packed-history-stress.ts) admits a data closure
in one commit: 32 or 128 distinct 64 KiB byte payloads represented by the existing
`mediaType`/base64 `raw` convention and referenced by one root. Every run disables
the payload cache, reads one payload and streams the full closure, comparing its
exact bytes with the build. Seed and measurement run in separate, sequential
processes with a 512 MiB heap limit and a 120-second timeout. This verifies data
transport, not installation of graphical resources or a new binary codec.

The previous `Store.get(sequence)` returned the entire record for each cold
value, repeatedly transferring and parsing unrelated content on the main thread.
`Store.get(sequence, ref)` now returns just the selected value's canonical JSON.
The SQLite worker uses its existing record table and the `->` operator; History
still verifies canonical encoding and the expected content hash. Full-record
verification stays in startup scanning. No schema, address or v1 marker changes.

Both implementations were measured on the exact same SQLite files, Node
24.21.0 / WSL2, 2026-09-26. Transfer below means UTF-8 payload returned by point
reads from the worker, excluding startup scan and worker-envelope overhead.

| Measurement | Before, 32 payloads | Before, 128 payloads | Selected values, 32 payloads | Selected values, 128 payloads |
| --- | ---: | ---: | ---: | ---: |
| First read response | 2,806,130 bytes | 11,222,834 bytes | 87,433 bytes | 87,433 bytes |
| First read time | 13 ms | 61 ms | 3 ms | 12 ms |
| Total point-read transfer | 95,408,420 bytes | 1,458,968,420 bytes | 2,887,960 bytes | 11,289,496 bytes |
| Stream export | 444 ms | 5,181 ms | 42 ms | 1,735 ms |
| Maximum event-loop delay | 19 ms | 59 ms | 8 ms | 7 ms |
| Process peak RSS, including open | 265 MiB | 317 MiB | 149 MiB | 272 MiB |

The bundles stayed at 2,800,665 / 11,202,297 bytes, with identical hashes across
implementations. The larger hash is
`9ec88da3e0acca489c5dc73a52b935f072129e10c76f878d139278c0961205b4`.
Both histories retained two commits with no new admissions during measurement.

The ordinary 80 MiB accumulated-input fixture also retained its exact bundle
hash and execution projections: 16.7 MiB retained main-thread heap, 871 / 470 ms
to open/replay and 1,135 ms to export. Archive restoration took 3,867 ms and peaked
at 823 MiB process RSS; it still materializes the archive. These are individual
local measurements, not memory or latency guarantees.

SQLite still reads and parses the containing record inside its worker. Repeated
lookups can therefore repeat work proportional to that record's size, as the
128-payload run shows. This change removes transfer/main-thread amplification;
it does not establish constant-time extraction or independent physical storage
of each value. The original journal remains the single durable source of truth.

After this change, the 50-session stress again completed all 2,000 Tools and
6,150 commits: 28.156 seconds, HTTP p95/p99 1.37/2.34 ms, event-loop p99 6.82 ms
and 4.300 seconds to reopen. The recovered bundle remained identical and no
effect repeated. The observed peak was again two active short Tools.

`npm run check` passed both TypeScript projects, the 100-file dependency check
and all 328 tests. Independent mutations replaced SQLite's `->` with `->>` and
removed History's expected-value hash check. The JSON-type and corrupt-cold-read
witnesses each failed as expected. Source and runtime versions remain unchanged;
all measurements used disposable histories, not the user's machine state.

## Failure witnesses and remaining limits

The archive changes passed the full `npm run check`: both TypeScript projects,
98-file dependency/ownership check and 310 tests. Independent mutations in a
disposable copy removed the traversal limit, trusted arbitrary caller-frozen
objects, and published output before completion. The three targeted witnesses
failed respectively on missing rejection, leaked mutation, and an incomplete
destination file. The working implementation retains all three guards.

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
- Startup reads bounded pages and ordinary payloads use a bounded cache, but
  metadata, graph edges and execution projections still occupy memory. Replay
  and canonical encoding use the main thread, and cold records require additional
  IO. Recovery checkpoints, retained-data policy, incremental import and
  large-object storage remain open.
- One machine still has one writer and one local authoritative database.
  Multiple writers, partitioning, remote storage, multi-user authorization and
  multi-machine consistency require their own contracts and witnesses. The
  asynchronous Store boundary permits another adapter without changing routine
  composition or the meaning of durable acceptance; it does not supply those
  distributed guarantees by itself.

Retain this workload as a bounded regression command, not a background benchmark
loop. Re-run it after changes to scheduling, storage, streaming or publication,
and report responsiveness, throughput and correctness separately.
