# TB 2.1 round o: trace audit and harness changes

## Evidence and limits

Run: `tb21-first20o-k1-minimax-m3-2026-09-10`, ordinary commit
`2bd1682a59941550566fa3adbf063efcf55556eb`, production Composition and full
seed, MiniMax M3, k=1, 20 tasks, five concurrent trials, no retries.
Baseline: `tb21-first20n2-k1-minimax-m3-2026-09-10`; the 20 task checksums match.
Both runs are under `bench/terminal-bench/results/` (ignored runtime artifacts).

The audit folds every trial log, decodes recorded invocation arguments and
error results from identity-verified Blocks, and reviews task actions, checks,
returns and verifier failures. Evidence locations below are line numbers in
the named task's `agent/berry/berry.log`, inside its `task__trial` directory.
Commands recorded in traces were inspected, not executed. Read-only analysis
outputs are in `/tmp/berry-round-o-audit/` and `/tmp/berry-o-*-folds.md`.

Result: **16/20**, previously **13/20**. All 20 returned; no Harbor exceptions.
There were **674 model admissions**, including compaction children. This is a
single stochastic paired run, not a causal estimate of any individual change.
There were **zero calls to acceptance, diagnose, counterexample or replan**.
The score increase cannot be attributed to execution of those routines.

| Task | Before → now | Model admissions | Machine seconds | Trace assessment |
|---|---:|---:|---:|---|
| adaptive-rejection-sampler | 0 → 1 | 55 | 710 | Five edit refusals; later functional checks and relaxed self-test threshold. A pass does not endorse weakening self-tests. |
| bn-fit-modify | 0 → 0 | 13 | 158 | 8/9 verifier checks; intervened graph representation/directions wrong despite a second inspection. |
| break-filter-js-from-html | 1 → 1 | 22 | 237 | Missing `/tests/filter.py`, then copied local fixture; repeated same test. Fixture repair changes what that local check proves. |
| build-cython-ext | 0 → 0 | 42 | 267 | Five overlapping-edit refusals; extensions imported but `ccomplexity` execution still hits a removed NumPy attribute. |
| build-pmars | 1 → 1 | 21 | 101 | Binary execution, linkage and debugger checks; no mechanical failure found. |
| build-pov-ray | 1 → 1 | 32 | 190 | Render/artifact and version checks; extra image-library setup increased work. |
| caffe-cifar-10 | 1 → 1 | 48 | 2441 | Long training and repeated dataset evaluation; second look cost about 564 s. No lost process exit. |
| cancel-async-tasks | 1 → 0 | 19 | 141 | 5/6 verifier checks; SIGINT test uses five tasks and concurrency five, missing queued-task cancellation. |
| chess-best-move | 0 → 1 | 14 | 336 | Repeated position reconstruction and candidate analysis; second look writes the answer. Do not remove it as pure overhead. |
| circuit-fibsqrt | 0 → 0 | 170 | 3588 | Largest outlier: repeated generator rewrites, four compactor calls, reasoning walls, wrong functional result despite placed artifact. |
| cobol-modernization | 1 → 1 | 19 | 95 | Useful comparison with original executable and files, then repeated same comparisons. |
| code-from-image | 1 → 1 | 6 | 26 | Short extraction/calculation/write/read sequence; no mechanical failure found. |
| compile-compcert | 0 → 1 | 97 | 1588 | Long build followed by executable and structured-program checks; no lost background work. |
| configure-git-webserver | 1 → 1 | 18 | 102 | End-to-end push and HTTP checks, including a second file. |
| constraints-scheduling | 1 → 1 | 8 | 91 | Reads calendars, writes event, checks output; no mechanical failure found. |
| count-dataset-tokens | 0 → 1 | 12 | 192 | Repeated dataset loading and alignment investigation; second look about 74 s. |
| crack-7z-hash | 1 → 1 | 21 | 143 | Extracted actual archive and wrote recovered answer; final check only reads it. |
| custom-memory-heap-crash | 1 → 1 | 37 | 365 | Debug/release executions and independent memory checks; strongest read chain is four. |
| db-wal-recovery | 1 → 1 | 13 | 72 | Recovers records and checks required count, fields and ordering. |
| distribution-search | 1 → 1 | 7 | 155 | Direct numerical verification, then repeats the same conditions. |

## Changes selected before implementation

### 1. Teach the existing atomic edit law at the refusal boundary

`build-cython-ext` rejected overlapping edits at lines 27607, 29250, 30927,
34379 and 36158. `adaptive-rejection-sampler` had ambiguity, mixed-shape and
overlap errors at 5394, 6115, 6869, 8481 and 9343. The model kept adjusting a
batch without understanding that every anchor addresses the same original file.

Keep one law: resolve the entire batch against the compared original, then
write once; never silently reinterpret it as sequential edits. Describe that
law in the tool definition and overlap error, identify both spans, and give
the repair: combine overlapping changes or use a separate call with the newly
returned file address. Witness rejection leaves the file unchanged and a
combined replacement succeeds. This fixes feedback, not model correctness.

### 2. Count compactions from their recorded invocation identity

The old fold reports three automatic starts and misses the explicit retry in
`circuit-fibsqrt`. There are four compact calls and three adoptions. The first
child fails (line 87983) after trying unavailable `write_file`; later children
try unavailable `bash` (289818, 578321). Adoptions stand at 155158, 308654 and
600548. The explicit retry's first adoption shrinks 842380 → 74143 bytes.

Extend the fold to include explicit invocations, deduplicate automatic starts
by request and slot, and preserve unknown attribution rather than joining by
position. Expose initiator and adopted/not-adopted state. Add a witness with
an automatic failure, explicit retry, sibling interleaving and adoption.

The compactor seed already explicitly says inherited instructions are evidence
and forbids executing the caller's task. Another paragraph is not a demonstrated
fix. Keep authority enforcement and bounded recovery; measure a frame-boundary
presentation change separately before claiming this model failure is solved.

### 3. Freeze benchmark installation to one revision

Code inspection found that `task.ts` is uploaded separately from the mutable
host checkout and the archive cache key names only a commit, not the project
subtree. Round o used a prepared correct subtree archive. A direct reproduction
confirmed that ordinary `git archive HEAD` from this checkout's subdirectory
already emits the correct relative layout; the earlier suspicion that this
command always archives the wrong root was incorrect. The provenance defects
and ambiguity of a manually populated commit-only cache remain. Neither is an
explanation of this run's four verifier failures.

Archive the project subtree identified by Git, cache by immutable tree identity,
and take the runner from that archive. Resolve the commit fully. Verify that
the host dependency lock matches the pinned tree before shipping host modules.
Test a temporary nested Git project and mutation of the host runner/lock after
pinning. No alternate reduced benchmark seed or runtime is introduced.

### 4. Make bounded workspace observations truthful

Code inspection found that `Workspace.absorb` labels files created/removed from
absence in a partial survey. A bound can hide an unchanged file, so absence is
not evidence. Unreadable directories were also silently treated as complete.
An external file disappearing during retention can throw after a successful
command; an oversized retention candidate can prevent later small files from
being retained. These are counterexamples in the mechanism, not proven causes
of a scored failure in this run.

Require a complete before survey for a creation claim and a complete after
survey for a removal claim. Preserve changes actually observed on both sides.
Mark inaccessible surveys partial. Bound retained bytes using the bytes actually
read, tolerate external read races, and keep considering smaller candidates
when one does not fit. Storage integrity errors must still propagate.

### 5. Remove the second spelling of acceptance policy

`shell.md` repeats acceptance policy already included through `terminal-work`.
Delete that duplicate and preserve its unique clean-build/scaffolding clause
in the shared policy. Clarify that a routine can match the current subproblem,
not only the operator's top-level wording. Keep all four routines and their
shared teaching. This is a compression/consistency change, not evidence of
increased routine use. No forced calls or benchmark-specific task routing.

### 6. Remove an obsolete receipt discriminator discovered during patch review

The file-content guard still required `ok` to identify a process receipt, while
the process producer had deliberately removed that redundant flag. Its old
witness manufactured a receipt with `ok`, so it missed the producer/consumer
drift. This is a code-level counterexample, not an observed round-o failure.

Recognize the existing shell/process receipt fields instead of an obsolete
flag. Keep the refusal's road to the actual file or stream content, and test
with a real ComputerTools bash receipt as well as a process observation.
This extends the repair to the consumer rather than restoring duplicate state.

## What this evidence does not justify

- No cache rewrite: median of per-task median cache shares is about 95.5%.
  Seven of ten drops are in the compaction-heavy circuit task.
- No new process supervisor or aggressive kills: four foreground releases
  have their observed exits delivered; no stream-idle walls were found.
- No global parallelism clamp: 22 multi-bash batches, largest span ratio 3.2.
- No blanket context shrink: nine prefix changes are all in the circuit task.
- No automatic reviewer yet: zero voluntary focused-routine calls; the separate
  production-seed diagnostic is not a controlled full-task improvement result.
- No claim that second looks always help: 19 phases, costly on some tasks,
  and only two file-tool writes (shell commands can write too). Cancellation's
  later file write creates a test, not a repair of `run.py`. Without evaluating
  the pre-look artifact independently, phase cost and final reward are not
  marginal benefit. Existing cost metrics remain; preserve the pre-look
  candidate externally in a future controlled experiment.
- No algebraic runtime rewrite from the 61.1 s of circuit inter-step overhead:
  profile graph traversal and projection first. The other tasks' cycle medians
  are roughly 25–59 ms; this run does not establish a general hot-path cause.

The semantic gaps call for discriminating observations: edge orientation at
the output boundary, actually executing each public extension, queued work
beyond the concurrency cap, and independent reference values for generated
circuits. They belong in task reasoning and general evidence discipline, not
task-name branches in the harness. Do not mark these four failures fixed by a
deterministic unit test of the harness.

## Implementation and validation

Items 1–5 were recorded before implementation. Item 6 was added during patch
review before repairing its consumer. All six are now implemented:

| Item | Changed surface | Validation |
|---|---|---|
| Atomic edit teaching | `world/files.ts` tool schema and overlap refusal | Conflicting batch writes nothing; consolidated edit writes once; all existing anchor/replay witnesses pass. |
| Compaction attribution | `folds/compaction-folds.py` | Automatic failure plus explicit retry, interleaved siblings, two slots in one batch, and missing completion witnesses. Re-folded all 20 archived trials. |
| Pinned installation | `src/berry_terminal_bench/agent.py` | Temporary Git projects at root and in a subdirectory; mutable host runner excluded; mismatched host lock refused; exactly three installation uploads. |
| Workspace observations | `world/workspace.ts`, `adapters/computer/file-system.ts` | Four combinations of survey completeness; lookup/read races; grown bytes; retention after an oversized candidate; inaccessible root; Memory failures propagate. |
| One acceptance policy | `seed/shell.md`, `seed/terminal-work.md` | Production seed/Composition witnesses in the complete suite; shared teaching remains included. |
| Current receipt recognition | `world/files.ts` | Real bash receipt from ComputerTools cannot be written as file bytes; process observation refusal; original content remains writable. |

The corrected compaction fold reports **4 calls, 3 adoptions**, including the
explicit retry: one model generation, **14.623 s** of generation time and
**38.0 s** to adoption. Total attributed compactor generation time is
**285.797 s**, previously 271.174 s. Those spans can overlap caller work and
must not be summed as extra task wall time.

Validation commands:

```sh
npm run check
python3 -m unittest discover -s bench/terminal-bench/folds -p 'test_*.py'
bench/terminal-bench/.venv/bin/python -m unittest discover -s bench/terminal-bench/tests -p 'test_*.py'
python3 bench/terminal-bench/folds/compaction-folds.py bench/terminal-bench/results/tb21-first20o-k1-minimax-m3-2026-09-10
git diff --check
```

Results: TypeScript and architectural checks pass; **343 Node tests pass**;
**6 fold tests and 1 installation test (two project layouts) pass**. Five Node
witnesses were added and existing witnesses retained. The bounded compression
pass removed the duplicated shell acceptance paragraph while moving its unique
clauses to the shared definition: the two seed files total **18 fewer lines**.
The final review of that policy and the touched filesystem boundary found no
further justified deletion. Behavioral fixes, diagnostics and regression tests
are reported separately from compression; the whole patch is not net negative.

No post-change live-model evaluation or new TB run has been performed. Unit
tests establish the mechanical laws, not fewer model retries, increased routine
selection or resolution of the four failed tasks. Those remain measurements
for the next controlled run. Dependency-lock equality also does not certify
arbitrary modifications inside a host `node_modules`; the install continues
to require a correctly installed host dependency tree.
