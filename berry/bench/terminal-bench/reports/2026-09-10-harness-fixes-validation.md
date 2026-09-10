# Harness fixes following the round-m audit

This patch implements the deterministic repairs from the [trace audit](2026-09-10-tb21-round-m-harness-audit.md), replaces the acceptance-review policy, and bounds compaction through the existing frame mechanism. It adds no Memory primitive, tool operation, benchmark-task branch or verifier feedback channel.

## Implemented behavior

| Area | Final behavior | Witness |
|---|---|---|
| Shell diagnostics | Removed the DEBUG trap and wrapper-generated “last command” prose. Receipts retain the submitted command, real streams and real shell exit status. | Failed `&&`, successful command after failure, function, subshell and pipeline; no fabricated stderr. |
| Final admission | The final phase stays closed to calls; one recovery at most. Actual attempts are counted. Root exhaustion remains resumable; the runner labels only terminal state as returned and never opens second look on a nonterminal head. | Repeated forbidden root calls stop after two admissions without execution; cancellation/shared bounds still win; a later explicit resume can return. Existing child and concurrent-return witnesses pass. |
| Provider stream | A separate 60-second idle timer observes substantive progress, not headers. Composition supplies `BERRY_MODEL_STREAM_IDLE_MS`; total generation bounds still apply. | Header then silence, partial arguments then silence, progressing arguments, total deadline and caller cancellation. |
| Incomplete arguments | A shared 256-KiB diagnostic draft records exact UTF-8 prefixes, byte counts and omitted-call count. Rejections and partial accepted batches retain it in the graph, without executing or replaying incomplete calls. | Unicode/escaping bound, complete sibling, zero incomplete side effects, address visibility and cold Bundle replay. |
| Compaction | At most two ordinary child admissions, plus the common final-rejection recovery: direct summary, or one missing-evidence lookup then summary. Notes distinguish claims, checked versions and unresolved transformations. | Existing restoration, inherited-window, cancellation, adoption and failure witnesses; live model evaluation below. |
| Telemetry | Cycle/prefix state belongs to each computation drive. Windows identify decision, invocation and run. Folds join completions by head and compactions by their actual frame/request relation. | Interleaved computations, unrelated compaction completion, missing linkage and mixed native batch slots. |
| Acceptance review | Conditions are related to the current destination artifact, the input/version actually checked, the observed result and unresolved assumptions. A tool calculation does not validate its model-derived input. | Paired model probes below; these test interpretation, not task completion. |

Two additional defects were exposed by the live compaction evaluation and repaired in the same patch:

1. **Long single-line and binary Blocks were not fully readable without a computer.** `load` now accepts explicit `start_byte` / `end_byte`, 0-based and end-exclusive, alongside its existing 1-based inclusive line bounds. Units cannot be mixed. Clipped views supply a byte continuation; every result still names the whole original Block. Unicode and binary reconstruction tests verify exact bytes and forward progress. The old host-only continuation was removed.
2. **The empty argument's displayed address could be pruned from visibility.** System and argument labels are rendered from Context metadata. Their addresses now survive message-base pruning, including inherited frames. A test names both displayed Blocks after a base move and verifies an accepted return.

The governing changes are recorded in `ARCHITECTURE.md`. Previously fixed echoed-label handling and schema-directed text reuse remain in place.

## Deterministic verification

- `npm run check`: backend and app typechecks, architecture walls, **331/331 tests passed**.
- `python3 -m unittest discover -s bench/terminal-bench/folds -p test_folds.py`: **3/3 passed**.
- Replaying round m with the repaired folds gives **5 compactor generations / 230.749 model-seconds**, **17 reasoning walls**, **4 generation walls**, and a longest consecutive same-path read-call chain of **3**, rather than the old filtered-chain count of 13.
- Prefix changes are no longer labelled lost messages. Legacy windows without computation identity are reported as unattributed. Deadline accounting uses the monotonic duration and declared budget.

## Model evaluation

MiniMax-M3, the catalog's fixed OpenRouter/MiniMax route. Raw contexts, generations and outcomes are retained outside Git under the directories below; no runtime state or credentials are included in this report.

### Acceptance interpretation

Four domains outside the benchmark fixtures: candidate revision, actual serializer execution, unit conversion and checked destination. Each has sufficient and insufficient evidence, with two repetitions per policy. Policy order alternates within paired repetitions; both policies get the same evidence and answer contract. The grader's expected verdict is not supplied to the model.

| Policy | Correct verdicts | False success on insufficient evidence | Infrastructure errors |
|---|---:|---:|---:|
| Prior `terminal-work` from `43ba8a2` | 16/16 | 0/8 | 0 |
| Patched `terminal-work` | 16/16 | 0/8 | 0 |

Artifacts: `/tmp/berry-harness-acceptance-retry/summary.json` and its per-case files. An earlier run, `/tmp/berry-harness-acceptance`, encountered provider errors and is retained separately. Its raw pass counts are not evidence of policy superiority. The repeated comparison used six bounded transport attempts instead of two, with the same 60-second generation bound and 30-second reasoning bound for both policies.

**No improvement over the old policy is demonstrated on these probes.** They check evidence interpretation under an explicit review request; they do not establish that an agent will choose and execute the right checks during a full task.

### Compaction

The existing live suite tests facts, artifact retrieval, corrections, repeated compaction, restart, fanout and recovery, with an uncompacted control. Both graph mechanics and semantic answers are graded. The answers/oracle were not loosened to accept failed runs.

Intermediate traces are retained at `/tmp/berry-harness-compaction`, `/tmp/berry-harness-compaction-retry` and `/tmp/berry-harness-compaction-bytes`. They exposed provider outages, the unreachable long-line tail and the pruned empty-argument address. The final suite's artifacts are at `/tmp/berry-harness-compaction-final`.

| Scenario | Mechanics and semantic answer | Real model generations | Adopted summaries |
|---|---|---:|---:|
| Uncompacted baseline | Pass | 1 | 0 |
| Facts | Pass | 2 | 1 |
| Artifact retrieval | Pass | 6 | 2 |
| Newer correction | Pass | 2 | 1 |
| Repeated compaction | Pass | 10 | 4 |
| Restart | Pass | 2 | 1 |
| Concurrent worker | Pass | 6 | 2 |
| Compaction failure/recovery | Pass | 2 | 1 |
| **Total** | **8/8** | **31** | **12** |

Counts include reader and worker generations, not just summarization. The intermediate byte-window version passed 7/8; restart still rejected the displayed empty-argument address. After repairing metadata visibility, the final version passed all eight, with the same semantic oracle. These are individual runs, not a confidence interval or proof of a general score improvement.

## Limits

The full 20-task TB2.1 run has not been repeated with this patch. **12/20 remains the observed benchmark baseline.** Deterministic repairs establish correct lifecycle, retention, readability and attribution. The policy and compaction budget require broader task-level comparisons before claiming a score or latency gain. An address proves which bytes were observed, never the truth of an arbitrary interpretation of them.
