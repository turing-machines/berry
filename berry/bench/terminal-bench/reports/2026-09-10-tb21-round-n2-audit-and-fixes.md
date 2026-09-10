# TB2.1 round n2: complete trace audit and invariant fixes

The completed run passed **13/20 (65%)**, against **12/20 (60%)** in round m.
Two tasks improved and one regressed. All 20 machines returned; Harbor reported
no trial exceptions. This is one attempt per task, not evidence that any one
change caused the score difference. The fixes below were made **after** this run.

## Evidence and scope

- Run: `tb21-first20n2-k1-minimax-m3-2026-09-10`.
- Installed snapshot: `611b54d5a8352b28b807c375aa0dfd3f628430a0` in all trials;
  snapshot tree `d9bd2e80d4dfc9c89c269c171c5bc0cacd80acdb`.
- MiniMax-M3 through OpenRouter, MiniMax upstream; Node 24.20.0; Harbor 0.22.0.
- Same 20 task inputs as round m, k=1, five concurrent trials, zero trial retries.
  Local dataset revision: `7131e4375048a0e408a8fb404b5f499d726b695b`.
- Job metadata timestamps: 2026-09-10 11:56:22.932088–13:09:52.403304, without
  timezone labels. Elapsed task seconds below use the runner's monotonic clock.
- Examined every result, invocation outline, rejection, return, process and
  compaction fold; read failing verifier outputs and relevant argument/result
  Blocks. Decoded argument and return Blocks were checked against SHA-256 identity.
  Archived shell commands were read, never replayed.
- Raw evidence is in the [ignored run directory][run]. `L` references below mean
  lines of that task's `agent/berry/berry.log`, not generated report lines.
- An earlier launch named `tb21-first20n-k1-minimax-m3-2026-09-10` failed before
  model calls because the prepared archive had the wrong root directory. It was
  stopped and relaunched with the corrected subtree archive; it is not a model
  attempt or part of the 20 scored trials.

## Every completed task

| Task | Round m → n2 | Admissions | Seconds | Reading of the new trace |
|---|---:|---:|---:|---|
| adaptive-rejection-sampler | 0 → 0 | 42 | 887 | Numerical failures remain; exponential sample generation fails. Final response admits an incomplete artifact. |
| bn-fit-modify | 0 → 0 | 40 | 296 | Required alphabetical tie-break contradicts the delivered edge orientation; second look checks other properties. |
| break-filter-js-from-html | 0 → 1 | 35 | 671 | Payload passes; accepted final return replaces the earlier final-admission loop. Two unavailable `/tests` probes add no evidence. |
| build-cython-ext | 0 → 0 | 52 | 341 | Installed imports and selected tests pass; an unexecuted extension still calls a removed NumPy attribute. |
| build-pmars | 1 → 1 | 19 | 104 | Successful build and public execution; fewer admissions than round m. |
| build-pov-ray | 1 → 1 | 75 | 1102 | Successful build/render, but more search and model work than round m; one adopted compaction. |
| caffe-cifar-10 | 1 → 1 | 64 | 3328 | Long build/training succeeds; process observations work, and second look measures train accuracy. |
| cancel-async-tasks | 1 → 1 | 18 | 155 | Successful implementation; second look exercises cancellation and changes the implementation. |
| chess-best-move | 0 → 0 | 23 | 345 | One winning move is found, but uniqueness is inferred from one principal variation; required alternatives are omitted. |
| circuit-fibsqrt | 0 → 0 | 166 | 3518 | Broken generator remains after repeated experiments; eleven reasoning walls and one large incomplete argument. |
| cobol-modernization | 1 → 1 | 20 | 129 | Successful comparison with the original implementation, including a synthetic valid case. |
| code-from-image | 1 → 1 | 8 | 44 | Independent recomputation consumes original image bytes and matches the output. |
| compile-compcert | 1 → 0 | 73 | 1575 | Default linking fails; adding a library flag to the demonstration hides an installation defect. |
| configure-git-webserver | 1 → 1 | 20 | 193 | Clone/push/HTTP behavior exercised; environment assumptions disclosed. |
| constraints-scheduling | 1 → 1 | 6 | 55 | Correct result; much of second look remains verbal enumeration. |
| count-dataset-tokens | 0 → 0 | 15 | 207 | Concatenation count substituted for separate-field sum; the final arithmetic claim is also false. |
| crack-7z-hash | 1 → 1 | 35 | 263 | Successful extraction and byte comparison; repeated proof adds cost without a measured earlier verdict. |
| custom-memory-heap-crash | 1 → 1 | 24 | 227 | Release/debug and leak checks pass; an external checksum is correctly refused as a Memory reference. |
| db-wal-recovery | 0 → 1 | 41 | 663 | Original bytes restored by address, final data passes; detours into runtime paths remain unnecessary. |
| distribution-search | 1 → 1 | 9 | 226 | Quantitative constraints verified on the delivered array; two reasoning walls recover. |
| **Total** | **12 → 13** | **785** | — | **20 returned, no Harbor exceptions.** |

## Main failure: a passing demonstration replaces the requirement

The second look fired in **19 trials**, consuming **91 admissions**, **77 calls**
(59 shell calls), and about **821 trace-wall seconds** summed across tasks.
Only three calls were `write_file`/`edit_file`; this excludes writes through bash
and must not be reported as the number of changed artifacts. These costs overlap
across trials. There is no independent pre-look verdict, so final rewards cannot
establish the second look's causal benefit.

- **CompCert:** L89900 runs the ordinary link; L95432 adds `-L/tmp/CompCert/runtime`.
  The first return is L101142. After second look starts at L101393, the model
  spends work on version identity and returns at L122570 without repairing the
  required default link. Verifier: `cannot find -lcompcert`.
- **Bayesian network:** the alphabetical-first node must be the child, requiring
  R → M. The artifact instead has M → R. The review fixes its own U-parent
  checker at L33826–L35511, then reports an extensive table at L39034 that does
  not establish the tie-break condition. Two DAG verifier tests fail.
- **Cython:** L67562 inspects installed extensions; L70039 runs selected tests.
  The final answer at L72623 calls the work complete while naming an untested
  public path. Verifier `test_ccomplexity` fails on the removed NumPy attribute.
- **Chess:** second look rereads the image at L11984 and reruns the engine at
  L13000. L15168 infers no other winning move from a unique principal variation.
  The verifier requires both `g2g4` and `e2e4`. Image rereading alone does not
  establish completeness of the solution set.
- **Token count:** the script at L2271 computes separate and concatenated counts.
  The final answer at L7253 claims `63841 + 15745 = 79566`; the sum and the
  verifier's expected answer are 79586. File existence and tokenizer identity
  do not settle the aggregation semantics.

**Implemented:** terminal-work now requires testing the original public use,
making aggregation/quantifiers executable, and attempting a counterexample to
the least supported condition. Failed or untested required conditions mean
incomplete; the final answer is not a copied evidence checklist. The runner
references this single teaching. Its regex path extractor, template expansion,
filesystem guessing and duplicated acceptance paragraph were deleted.

This is a policy correction, not a claim that semantic errors are eliminated.
An independent routine/frame is a promising next experiment: derive criteria
from the addressed original task, compare artifact evidence, and return a missing
check. Its output is advice until an actual observation tests the criterion.
Voluntary invocation does not guarantee execution on long tasks. No new automatic
reviewer, Memory operation or forced lifecycle transition was added in this patch.

## Confirmed mechanical fixes

1. **One computer receipt projection.** Background observations printed long-stream
   addresses without retaining them as receipt edges. Bash used a separate path
   that interpreted reference-looking external output as graph links. Both now
   use `appendReceipt`: only explicit producer links bind edges; external text
   stays literal. Stream and file-version references survive a cold Bundle import.
   Streams share one inline byte allowance and Unicode previews do not split a
   code point. New witnesses check two long streams, final exit visibility, exact
   restored bytes, and external text that resembles both known and unknown addresses.
   This is a code/witness finding, not an established cause of a scored failure.
2. **Observed shell facts replace guessed explanations.** Removed command regexes
   and numeric-exit tables that claimed which pipeline stages ran, what buffered
   output, or which process killed another. `exit 141` need not mean SIGPIPE;
   an `||` recovery can run later stages. Removed `ok: true` from bash receipts:
   actual exit code, signal and released-process state already describe the outcome.
   Tests cover real pipeline behavior, explicit reserved-looking exit codes,
   actual signals and silence without invented causes.
3. **Workspace observation is one operation.** Removed mutable `#after` and the
   implicit `changes()` → `absorb()` ordering protocol. `absorb(memory, before,
   after)` derives changes and retains bytes from its explicit snapshots. Existing
   restoration and changed-file witnesses remain green.
4. **Incomplete output remains data.** Circuit's 105,730-character argument really
   ends inside a JSON string despite provider status `completed`. All **105,742
   received UTF-8 bytes** are present in its bounded draft; no missing suffix was
   executed. Recovery now says “not executed” and points to retained data instead
   of claiming the argument was lost or prescribing unavailable file tools.
   The codec decodes each argument once per output projection and shares that
   gate with native replay. Incomplete native calls never enter replay.
5. **Measurements retain uncertainty.** Runner summaries preserve the first return
   and second-look start, elapsed time, head and status even on a continuation
   fault. Removed a fabricated `contextBytes` default. Trace folds include second-
   look cost and all shell calls; fixed an undefined end timestamp when an exited
   process had no observed delivery. Instrument labels now explicitly scope model
   and tool seconds to closed measured cycles.
6. **Documentation matches the standing implementation.** Fixed contradictory
   timeout prose, the catalog's MiniMax address format, and compactor instructions
   that described inherited native messages as one quoted message.

Across `receipt.ts`, `computer-tools.ts`, `workspace.ts`, `responses-codec.ts` and
the runner, these changes remove **68 net lines** against the evaluated snapshot.
New evals, witnesses and this report are additional code/documentation; this is
not a claim that the entire patch is net-negative. A second inspection of these
mechanisms found no further behavior-preserving deletion justified by this audit.

## What the runtime measurements establish

- 19 reasoning walls, one generation wall, zero stream-idle walls. Circuit owns
  eleven reasoning walls. The transcript does not establish a better universal
  time limit; hardcoding task-specific limits would hide the algorithmic failure.
- Three adopted compactions use four generations and **120.891 model seconds**;
  round m used five generations and 230.749 seconds across two compactions.
  Workloads differ. No repeated path appears in the fold's five-generation
  before/after scope; this is not a proof that compaction never causes rereading.
- About **38 seconds of measured overhead across 743 closed cycles**. Seventeen
  attributed prefix changes, zero unattributed windows, no measured stream gap
  above 60 seconds. Closed-cycle times exclude terminal/unclosed cycles and may
  overlap. These numbers do not justify replacing the scheduler wholesale.
- One released foreground line, seven subsequent stdin calls, no tracked exit
  left undelivered by the fold. Caffe's final artifacts pass.
- Two HTML probes name unavailable `/tests`; DB searches runtime directories while
  trying to restore an original file already available through `write_file {from}`.
  These are inefficient detours, not evidence that a hidden verifier was read.
  The address gate remains intact: Caffe's guessed edit base is refused, then the
  model reads the file and edits from its actual address.

## Validation and live policy comparison

- `npm run check`: **335/335**, including TypeScript and architecture checks.
- Python fold witnesses: **4/4**. Runner syntax check and `git diff --check` pass.
- New `acceptance-action-eval.ts`: real Model → Machine → Computer executions,
  four non-benchmark fixtures, two repetitions, old/new policies paired under the
  same current mechanics. Every candidate initially fails an independent oracle
  while its own demonstration passes. Oracles are not put in model context or its
  workspace. Contexts, generations and cold-replay Bundles are retained.

| Action fixture | Evaluated snapshot policy | New policy |
|---|---:|---:|
| Default environment | 1/2 | 2/2 |
| Public execution | 2/2 | 2/2 |
| Separate-order aggregation | 2/2 | 1/2 |
| All tied solutions | 2/2 | 2/2 |
| **Total** | **7/8** | **7/8** |

Both policies returned in every case; the new policy's failed aggregation answer
explicitly claimed the wrong condition held. Old/new totals were 42/47 generations
and 43/41 calls. **No overall policy improvement is established.** Unlike the old
16/16 interpretation eval, this evaluation exposes actual unrepaired artifacts.
An initial evaluator-only launch failed on fractional `AbortSignal.timeout` values
before live generations; integer rounding fixed it, and those runs are excluded.

Live artifacts: `/tmp/berry-round-n2-action-eval-v2/summary.json`; full test log:
`/tmp/berry-round-n2-check-complete.log`. Reproduce with the README's action-eval
command and `EVAL_BASELINE_POLICY` pointing to the snapshot's terminal-work file.
The full 20-task benchmark has **not** been rerun after these newest changes.

[run]: ../results/tb21-first20n2-k1-minimax-m3-2026-09-10
