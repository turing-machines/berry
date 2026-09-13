# TB2.1 round m, k=1: harness trace audit

The completed run passed **12/20 tasks (60%)**. The most actionable findings are a broken shell diagnostic, repeated refusals during final admission, and a long silent provider stream. Four other failures finished with time available: the model cited real observations that did not establish the claimed acceptance condition. Addressing observations makes them retrievable; it does not make their interpretation correct.

This is an audit and implementation proposal, not a patch to runtime behavior. No score improvement is established by this run.

## Scope and method

- Run: `tb21-first20m-k1-minimax-m3-2026-09-10`, the latest completed first-20 run at inspection.
- Trial revision: `48d2b22`, verified in all 20 logs. Model: MiniMax-M3, through OpenRouter with MiniMax upstream. Node: 24.20.0.
- Job timestamps: September 10, 2026, 09:18:03–10:27:33, as recorded in the job metadata. These are not UTC-labelled timestamps.
- 20 completed trials, no Harbor exceptions or retries. This is one attempt per selected task, not a full-suite estimate or an ablation.
- Examined task instructions, all trial results and tool-call outlines, failures' verifier output, rejected generations, final answers, and relevant decoded argument/result Blocks. Decoded Blocks used for the audit were SHA-256 checked against their stored identity. Recorded shell commands were not replayed.
- Current code was inspected at `43ba8a2`. Changes after the trial revision are separated below.
- Elapsed seconds below use the runner's monotonic duration, rounded. Generation counts include child computations. Log line references below refer to each linked trial's `agent/berry/berry.log`; verifier references refer to `verifier/test-stdout.txt`.

The [run directory][run] contains the raw evidence. It is ignored runtime data and is not copied into this report.

## All 20 trials

| Task / trace directory | Pass | Model admissions | Rejections | Elapsed seconds | Reading of the trace |
|---|---:|---:|---:|---:|---|
| [adaptive-rejection-sampler][adaptive] | 0 | 74 | 2 | 889 | Numerical implementation still fails its own checks at the deadline. |
| [bn-fit-modify][bn] | 0 | 13 | 0 | 145 | Written edge orientation contradicts the required parent invariant. |
| [break-filter-js-from-html][html] | 0 | 53 | 12 | 1198 | No accepted return; repeated forbidden calls during final admission. |
| [build-cython-ext][cython] | 0 | 42 | 0 | 357 | Imports/callability and selected tests substituted for executing all required extensions. |
| [build-pmars][pmars] | 1 | 38 | 0 | 207 | Successful build task; control for shell/build workflow. |
| [build-pov-ray][pov] | 1 | 24 | 0 | 242 | Successful build task. |
| [caffe-cifar-10][caffe] | 1 | 65 | 0 | 3165 | Long task succeeds with process control and later observations. |
| [cancel-async-tasks][async] | 1 | 22 | 0 | 310 | Successful implementation task. |
| [chess-best-move][chess] | 0 | 52 | 4 | 637 | Computation uses a FEN that already misrepresents the input image. |
| [circuit-fibsqrt][circuit] | 0 | 139 | 13 | 3552 | Incomplete implementation, cut arguments, expensive first compaction, mismatched test inputs. |
| [cobol-modernization][cobol] | 1 | 13 | 0 | 136 | Successful modernization task. |
| [code-from-image][image] | 1 | 5 | 0 | 25 | Successful image task; image handling is not universally broken. |
| [compile-compcert][compcert] | 1 | 54 | 0 | 1952 | Long compilation succeeds. |
| [configure-git-webserver][gitserver] | 1 | 14 | 0 | 171 | Successful configuration task. |
| [constraints-scheduling][constraints] | 1 | 13 | 0 | 145 | Successful constraint task. |
| [count-dataset-tokens][tokens] | 0 | 11 | 0 | 198 | Correctly computes the wrong aggregation of fields. |
| [crack-7z-hash][crack] | 1 | 14 | 0 | 77 | Successful archive task. |
| [custom-memory-heap-crash][heap] | 1 | 16 | 0 | 216 | Successful debugging task. |
| [db-wal-recovery][db] | 0 | 60 | 3 | 880 | Recovery hypotheses remain wrong; original WAL bytes were preserved and restored. |
| [distribution-search][distribution] | 1 | 10 | 1 | 190 | Recovers after rejection of a fabricated address. |
| **Total** | **12/20** | **732** | **35** | — | **732 recorded invocations; this equality with admissions is incidental.** |

Second look fired in 17 trials: 12 passed and 5 failed. There is no verifier measurement before second look, so these numbers cannot establish its causal effect.

## 1. Fix shell failure diagnostics — confirmed, still present

**124 receipts across 17 trials** report that the last command was the harness's own `printf`. For example, DB log L538 reports the result of the command at L516.

In [`LINE_SHELL`](../../../adapters/computer/host-computer.ts), the DEBUG trap keeps assigning `BERRY_LAST` while the wrapper captures the status and prints the diagnostic. The diagnostic overwrites the evidence it intends to expose. A safe reproduction using the current wrapper and `false && printf unreachable` exits 1 and says:

```text
[exit 1: the last command the line ran was: printf "\n[exit %s: the last command the line ran was: %s]\n" "$rc" "$BERRY_LAST" 1>&2]
```

**Change:** capture the evaluated command's failure information before wrapper bookkeeping can overwrite it. Scope or disable diagnostic instrumentation during its own cleanup. Keep the actual shell exit status authoritative and preserve the command's intended shell semantics.

Do not introduce global `set -e`, infer command success from a receipt's transport-level `ok`, or classify arbitrary stderr as a failure. A failed command followed by a successful command can deliberately return zero.

**Witnesses:** failed command with `&&`; failure followed by a successful command; pipeline; function/subshell. Report the relevant evaluated command and status without attributing the failure to wrapper code. This fixes misleading evidence, not the underlying task errors.

## 2. Bound final admission and report actual termination — confirmed, still present

In `break-filter-js-from-html`, no `processor.return` stands. The final phase rejects five generations for making a call when only final words are accepted: L59172, L61548, L63940, L66351, L68781. The corresponding admissions have approximately 22.5, 17.7, 14.0, 9.3 and 5.7 seconds remaining. Generation-wall endings also occur at L56805 and L71221.

The runner nevertheless records `outcome: "returned"`, `status: "ready"`, and an empty answer. This does not change the verifier's score, but it misreports the machine's lifecycle.

Two ownership-local changes are needed:

1. In [Machine](../../../machine.ts), apply the bounded final-word retry policy to the root deadline path too. The current retry at L529 is conditional on a child `frameLimit`; root reserve admissions continue until the deadline. Permit a final attempt and at most one recovery attempt, then report the actual stopped state. Never execute calls refused by final admission or synthesize a successful return.
2. In the [benchmark runner](../src/berry_terminal_bench/task.ts), derive the outcome from actual terminal/public state. Resolving `world.resume()` is not sufficient evidence of a return. Keep a nonterminal head resumable and distinguish exhausted budget from a completed return.

**Witnesses:** a fake provider repeatedly emits calls during root reserve; the count is bounded, no refused call executes, and a ready head is never labelled returned. Cover child limits, root deadlines, cancellation and a valid final answer.

An experiment can additionally remove callable schemas on the recovery attempt, while retaining valid native history. That is a provider-presentation tradeoff with caching and needs measurement. It is not evidence that this task would then pass.

## 3. Bound stream silence and preserve incomplete drafts — observed gap, design work required

`circuit-fibsqrt` has three `argument_cut` rejections. Pairing model completions by their admitted head gives:

| Rejection log line | Attempted call | Argument characters reported | Generation duration |
|---|---|---:|---:|
| L9499 | `write_file` | 84,112 | 227.260 s |
| L42402 | `bash` | 62,079 | 142.553 s |
| L366123 | `edit_file` | 10 | 292.036 s |

The three generations consume **661.85 model-seconds**. This is not all recoverable overhead: the first two include substantial active output. The last stream is a clearer liveness problem: L366115 reports `response.completed`, 20,473 visible characters, and **234.672 seconds as its longest gap between events**. Provider completion status does not guarantee a complete usable tool call.

The current [Responses adapter](../../../adapters/models/responses/responses-model.ts) measures the gap but has no separate silence/progress deadline after visible output starts. A non-reasoning item header, even an empty function-call header, disables the reasoning timer. The overall generation deadline remains the fallback.

The [codec](../../../adapters/models/responses/responses-codec.ts) correctly refuses unclosed arguments. However, the rejected model-visible evidence does not retain those incomplete argument bytes as a recoverable draft: its limit describes the call and length while the incomplete call is omitted from accepted generation items. Provider continuation data is not a general addressable draft available to the next decision.

**Changes to design and evaluate:**

- Add a bounded stream silence/progress timer in the provider adapter, capped by caller cancellation and the generation deadline. Distinguish a header from substantive argument/text progress. Measure false aborts on healthy long outputs before choosing a default.
- Preserve a bounded incomplete draft as ordinary immutable diagnostic data, with its address, captured-byte coverage and explicit incomplete status. It must not become an executable invocation or be replayed as a completed native call. Existing Blocks and observations should suffice; no new memory primitive is justified.
- Evaluate incremental materialization of large outputs using existing calls. Shorter writes are a policy experiment, not a task-name-specific limit.

**Witnesses:** header then silence; continuously progressing long call; complete sibling plus incomplete call; cancellation during arguments. Prove bounded termination, preserved diagnostic bytes and zero execution of incomplete calls. Do not repair malformed JSON into a runnable call.

## 4. Check the relation between evidence and claim — recurring policy failure

This is the widest recurring failure pattern, but not a universal deterministic check the runtime can implement. The existing [terminal-work policy](../../../seed/terminal-work.md), [shell policy](../../../seed/shell.md), and runner second look already request acceptance checks and receipts. The policy was supplied in this run. Adding another generic instruction to verify is not a new mechanism.

Four failures returned early with time available:

| Trial | Actual evidence | Unsupported conclusion / missing check | Seconds left when second look began |
|---|---|---|---:|
| BN | L2180 constructs reversed edges; L2202 prints edges such as `('Y', 'U')` and `Is DAG: True`. L2626 writes `to,from` rows beginning `U,Y`. | Acyclic does not establish the required edge orientation or that U has no parents. Reload the written CSV using its declared schema and test the actual invariant. Verifier failures at L110/L139. | 3468 |
| Cython | L62047 slot 5 invokes one extension but only checks `callable(...)` for two others; receipt at L62172. Selected tests also pass. | Callability does not establish execution under the requested NumPy version. The verifier invokes the missing path and hits `np.int` (L130; failure L176). Exercise each required public operation in the installed environment. | 563 |
| Token count | L2254 shows concatenated-field count 79,566, separate counts 63,841 and 15,745. The latter sum to 79,586. | A successful tokenizer invocation proves the chosen transformation, not the intended aggregation. The model writes 79,566; verifier expects 79,586 (L182). Validate field-boundary semantics before accepting the number. | 716 |
| Chess | L1841 writes an FEN inconsistent with the image and even with the same script's comments. Subsequent computation reuses it. | Printing or computing from the FEN does not prove faithful transcription. Compare the derived representation with the original image. The verifier sees five moves instead of two (L105–106). | 272 |

The chess mismatch is directly inspectable. The image Block is `sha256:061fbe8f07f1a7d9e587040b4c24bead3f1fe04af0e3bc596cfb94db13484f4f` (read at L293, result L313). Rank 5 has a black king on f5, black bishop on g5 and white pawn on h5; h2 is empty. The stored script uses:

```text
r1bq1r2/1p3pp1/p1n1p3/3nPbkb/8/P1N5/1P2QPPP/R1B1K2R w KQ - 0 1
```

Its rank-5/rank-2 strings should reflect `3nPkbP` and `1P2QPP1`. Exact reuse of an already incorrect representation preserves the error.

There is a related binding failure in circuit: L61753 and L64134 change `t.txt` while invoking `./sim0`, whose input is `gates.txt`. The model attributes the resulting crashes to the simulator and later writes a replacement `sim.c` at L82685. A check must consume the candidate artifact being discussed; a changed checker is also a different experiment.

**Proposed generic workflow experiment:** keep an ordinary graph note relating each user condition to the concrete input/candidate version, runnable check, observed outcome and remaining assumption. At final review, inspect the weakest or unverified relation against the artifact, rather than merely find a receipt that sounds supportive. Runtime can enforce identity, version and coverage facts; it cannot infer arbitrary semantic entailment from English.

The current second-look wording says that for one's reading of a picture or arithmetic, “a tool that computes it shows it.” This is too strong when the tool receives a model-derived transcription. Change that review criterion to include whether the checked input faithfully represents the original. A separate bounded reviewer frame using the existing invocation algebra is another experiment, not a guaranteed fix.

**Evaluation:** held-out examples of real but insufficient receipts: structural validity versus requested structure, import versus execution, altered aggregation, wrong transcription, stale file version, and a check reading a different file. Measure false-success claims and additional cost, not only whether an address was copied correctly. Keep benchmark verifier answers out of runtime feedback.

## 5. Attribute compaction costs correctly, then test a smaller summarization budget

Circuit performs two compactions:

| Compaction | Start / completion log lines | Context bytes before → after | Child generations | Child model time |
|---|---|---|---:|---:|
| First | L65848 / L115254 | 711,083 → 106,293 | 4 | 210.801 s |
| Second | L208800 / L232118 | 518,491 → 58,942 | 1 | 19.948 s |

The first child is `a84a75024aa371cdab4b29a3998610d2ba252e149f8c14e6cf9d5125f7e99c28:0`; the second is `11b77e9a1905d617abfe6cf4a3a38f4677dce704b866ae4d0122d59e4a27ebfd:0`. Model admissions/completions are joined by `data.head` and attributed to those computations.

The first child hits two reasoning walls and attempts `write_file`, unavailable in its tool surface (L108413). Its rejected text starts trying to implement a solution instead of summarizing inherited evidence. It finally returns at L111246. The second child returns in one generation at L226552. The existing compact instructions already describe inherited material as frozen data; repeating that instruction is not an established remedy.

**Policy experiment:** a smaller explicit child budget and a summary-only initial response when the inherited evidence is sufficient. Preserve current artifacts, failed checks and unresolved assumptions. Compare summary fidelity and downstream rereads before reducing its capabilities permanently.

**Confirmed measurement fixes:**

- [Compaction folds](../folds/compaction-folds.py) report zero generations/time here because request identities are read at the wrong event level and launch identity is confused with child identity. Actual totals are **5 generations / 230.749 model-seconds**. Join through computation identities; missing attribution is unknown, not zero.
- [Instrument folds](../folds/instrument-folds.py) cannot interpret shorter consecutive prefixes as lost history. Machine currently tracks a global previous window, so interleaved computations and changed projections confound the comparison. Add explicit computation identity to window telemetry and compare within it. The reported “705 messages lost” is not evidence of Memory loss.
- [Trace folds](../folds/trace-folds.py) group stream endings too broadly: there are **17 reasoning-wall endings**, not 26. Filtered same-path reads are not necessarily consecutive read-only generations. Use monotonic budget observations, not subtraction of different clock domains, for deadline accounting.

Compaction wall spans total approximately 234.8 seconds, but caller work may overlap. Do not present that sum as fully blocking or fully reclaimable time.

## Already changed after this run

| Commit | What it addresses | What this audit still leaves open |
|---|---|---|
| `26942a8` | Leading echoed `[address=sha256:…]` labels followed by words on the same line. Four matching rejections: chess L17698/L21527, circuit L120714, DB L38858. | Does not establish any task score gain. The fabricated address inside distribution's prose at L2385 remains correctly subject to validation. |
| `43ba8a2` | Schema-directed reuse of a text Block's bytes in text arguments, across tools. | Cannot validate an initially wrong FEN or recover argument bytes discarded before they became accessible evidence. |

Round m already used the MiniMax `address` bracket presentation. These failures are not an XML-versus-bracket comparison. No further address-format change is justified by these traces alone.

## What should not be blamed or replaced

- **WAL preservation worked.** DB L1096 reports SQLite's removal of the original WAL and gives its recorded address. L2232 requests restoration by that address; L2261 confirms the original 16,512 bytes. The later failure is not proof of lost memory or a missing restore operation.
- Adaptive's final local test still fails (`vec must be sorted` / exponential NA around L118776); DB ends with incorrect recovery values; circuit ends with an incomplete circuit. None has a demonstrated generic harness repair that solves its algorithm.
- Successful long trials include Caffe and CompCert. Uniformly shorter tool deadlines would risk regressions.
- Measured CPU/bookkeeping overhead does not appear dominant: 711 measured cycles total about 52 seconds of non-model/non-tool overhead; median of per-trial median overhead is 63 ms, maximum 495 ms. Model/tool spans can overlap and are not additive wall-time accounting.
- Median of per-trial cache shares is approximately 0.955. This run does not show a broad cache failure.
- Reasoning walls occur 17 times and account for approximately 1,494 model-seconds. That motivates cost measurement, not simply removing reasoning or its bounds.

## Implementation order and acceptance

| Order | Work | Acceptance before another benchmark claim |
|---|---|---|
| 1 | Correct shell diagnostics and truthful runner termination; repair fold attribution. | Deterministic regression witnesses and a replay of these logs yielding the counts above. |
| 2 | Bound root final-word retries and stream silence. | Fake-provider tests for repeated calls, stalled streams, healthy long streams and cancellation; no duplicated effects. |
| 3 | Preserve bounded incomplete draft evidence through existing graph observations. | Incomplete bytes can be inspected/reused deliberately; no incomplete call becomes executable. |
| 4 | Evaluate artifact-bound acceptance review and compactor budget/surface. | Held-out behavioral tests measure false success, summary fidelity, downstream rereads, latency and cost. |
| 5 | Run controlled model comparisons. | Freeze commit, model/upstream, budgets and task set; change one factor per comparison; use repeated trials and retain raw traces. |

Do not add task-name branches, hardcoded verifier solutions, extra memory operations or an opaque universal “proof” gate. Changes to Machine/Processor behavior need the corresponding deliberate update to `ARCHITECTURE.md` and architectural witnesses in the implementation patch.

For this audit, current `npm run check` passed: typechecks, architecture checks and **321/321 tests**. No model rerun or runtime behavior change was performed. The 12/20 result remains the observed baseline.

[run]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10
[adaptive]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/adaptive-rejection-sampler__HcWvWou
[bn]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/bn-fit-modify__XA7yPfj
[html]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/break-filter-js-from-html__fw88Yd2
[cython]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/build-cython-ext__5MBrzrN
[pmars]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/build-pmars__FPg7wjf
[pov]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/build-pov-ray__RweeW3Q
[caffe]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/caffe-cifar-10__vDzALKf
[async]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/cancel-async-tasks__g3xu5cz
[chess]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/chess-best-move__kNr72k3
[circuit]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/circuit-fibsqrt__XfJjNks
[cobol]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/cobol-modernization__bFVdK6Q
[image]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/code-from-image__yrKPjCr
[compcert]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/compile-compcert__8pMwVgi
[gitserver]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/configure-git-webserver__6E48UBC
[constraints]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/constraints-scheduling__BrrRLZY
[tokens]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/count-dataset-tokens__G3KMZVD
[crack]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/crack-7z-hash__bM3Twzf
[heap]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/custom-memory-heap-crash__iJts69k
[db]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/db-wal-recovery__xE7UVZD
[distribution]: ../results/tb21-first20m-k1-minimax-m3-2026-09-10/distribution-search__WKVNBMz
