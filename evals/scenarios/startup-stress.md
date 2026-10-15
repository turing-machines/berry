# Startup and reset scaling audit

Date: 2026-10-02. Runtime: Node 24.21.0, Linux/WSL, disposable local SQLite
files. These are individual controlled measurements, not latency guarantees.

## Cause and repair

For every restored event, execution and port projection updates serialized,
parsed and deeply froze the entire preceding execution view. A long stream
therefore repeatedly copied all earlier records and hydrated call outcomes.
Port duplicate detection also scanned all preceding records. Ten thousand small
messages in one execution took 189.58 seconds to replay, although opening and
verifying its 5.87 MB SQLite History took only 0.33 seconds.

Control now reconstructs exclusively owned projections and seals them before
returning the machine. Port replay appends to private arrays and checks IDs
through a temporary per-port set. Event validation, sequence checks, temporal
references, quotas and outcome semantics remain shared with ordinary admission.
Live admissions still prepare independent snapshots before committing and never
mutate an already published view. The common JSON snapshot owner reuses its
validated frozen descendants while rejecting caller-frozen shortcuts, malformed
properties and excessive nesting. There is no new persistent checkpoint or
format, and accepted History is not rewritten.

The shared JSON law is a closed portable factory: the host instantiates it for
snapshots and the JavaScript evaluator instantiates the same factory in its
isolated realm. Full-suite diagnosis caught an initial attempt to embed only
the encode wrapper, which lost its transform closure. The portable-codec witness
and actual code-routine tests cover that integration before delivery.

## Measurements

“Load” is History.open plus Control.open. “Full reset” includes HTTP admission,
Host shutdown, Reset.complete, empty reopening and a fresh HTTP owner reporting
the new generation. Fixture generation, validation and evidence export are
outside those timings.

| Case | Database | Load | Reset.complete | Full reset |
| --- | ---: | ---: | ---: | ---: |
| Before: 10,000 messages, one execution, shared payload | 5.87 MB | 189.91 s | 0.44 s | Not measured |
| Fixed: 10,000 messages, one execution, shared payload | 5.87 MB | 0.43 s | 0.42 s | 0.49 s |
| Fixed: 100,000 messages, one execution, shared payload | 58.67 MB | 3.82 s | 3.63 s | Not measured |
| Fixed: 100,000 unique 1 KiB payloads, one execution | 205.32 MB | 12.68 s | 7.29 s | 7.36 s |
| Fixed: 100,000 unique 1 KiB payloads, 1,000 executions | 207.37 MB | 12.53 s | 6.38 s | 6.46 s |

The startup bottleneck was reproduced; the original lightweight reset fixture
was already fast. Reset still validates the complete old History while holding
the exclusive writer lock, then securely deletes its records. That linear cost
is included above. No integrity check or durable acknowledgement was removed.
The scenario's regression ceilings are 30 seconds each for load and full reset.

All successful trials checked every message's ID, sequence and exact payload,
completed outcomes, immutable published views, no additional work after pump,
preserved machine identity, advanced generation, missing old values and removal
of an owned workspace file. Dedicated tests also cover caller mutation, JSON
nesting and invalid properties, forged duplicate port IDs, retained views after
live admission, reset locking, stale generations and lost acknowledgements.

## Retained evidence

The baseline failure and intermediate attempts remain retained:

| Trial directory | Result |
| --- | --- |
| `/tmp/berry-eval-gYY8s8` | Original implementation fails the load ceiling; full History retained. |
| `/tmp/berry-eval-RftxTH` | Snapshot sharing alone passes at 10,000 records; superseded by linear port replay. |
| `/tmp/berry-eval-nCgAGf` | 100,000 shared-payload records pass. |
| `/tmp/berry-eval-qeLRjf` | Harness error: HTTP client omitted its required fetch dependency; subject History retained. |
| `/tmp/berry-eval-FLHZaY` | 10,000 records and full HTTP reset pass. |
| `/tmp/berry-eval-vpcavO` | 100,000 unique payloads in one execution pass. |
| `/tmp/berry-eval-wp60IF` | 100,000 unique payloads across 1,000 executions pass. |

Run the [scenario](startup-stress.ts) through the shared harness with
`--resource eval-laptop`; [the harness guide](../README.md) describes the input.
Each run captures its own source snapshot and retains the complete pre-reset
canonical History. No user machine or client profile is a fixture.

These tests do not establish append throughput, physical cold-disk behavior,
bounded total heap or arbitrary service shutdown
latency. Metadata and hydrated execution projections remain resident. Very large
call lists and repeated historical point-in-time inspection retain their own
array traversal costs; this audit does not claim constant-time arbitrary replay.

## Packaged Windows verification

The final combined worktree passed `npm run check`: 1,018 tests, both TypeScript
projects and the architecture check. An isolated checkout of this repair plus
the portable-codec integration also passed all 1,015 tests. Full Windows builds
completed before exercising their manifest-pinned distributions.

The final artifact identity is
`d602a051aca3c8e6e1b9754f7273ba9c31b8203e05219dd96779273d143b4169`.
The former desktop startup stress scenario, since removed, used DesktopDriver and
DesktopSession with a dedicated Windows profile/backend and Windows Job Object.
It restored an exact canonical fixture before opening that profile, then
measured the packaged backend, not the evaluator's source implementation.
These two runs use shared-payload fixtures; the large unique-payload workload
above was measured on Linux/WSL.

| Final Windows trial | Records | Start machine to ready | UI reset to ready |
| --- | ---: | ---: | ---: |
| `/tmp/berry-eval-x5zu4y` | 10,000 | 2.97 s | 1.36 s |
| `/tmp/berry-eval-oHvTUU` | 100,000 | 6.57 s | 5.26 s |

Reset follows Settings → Reset machine → Erase and restart. It requires the
same machine identity, a newer generation, removal of an owned workspace file,
and an enabled Send button for an unsent draft after reconnecting. It retains
both pre-reset and post-reset History plus native screenshots. No model request
is needed. These are individual local timings with ordinary filesystem caches,
not cold-disk guarantees or arbitrary generated-service shutdown measurements.

Earlier Windows attempts are retained: `/tmp/berry-eval-Njm8Yi` and
`/tmp/berry-eval-d1I3IQ` checked backend-only reset; `/tmp/berry-eval-CwHSGh`
failed because the harness expected a literal connected status that the client
does not display. `/tmp/berry-eval-fA0s3Y` passed the corrected UI journey on the
isolated repair artifact. The final two trials above use the same combined
artifact that is installed in `C:\Berry`.
