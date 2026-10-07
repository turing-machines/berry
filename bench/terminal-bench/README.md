# Terminal-Bench 2.1

This is a Harbor **installed agent** for the new root Berry implementation.
Harbor owns task containers, deadlines and the independent verifier. Berry runs
the ordinary `bundles/workspace/main.md` composition with its production model
catalog, file Tools, process sessions, compaction, Control and SQLite History.
The container's initial working directory is the actual workspace; no staged
workspace is copied back after the agent finishes.

## Run

Requirements: Linux x86_64 (WSL works), Docker, Git, `uv`, network access for the
initial dependency/dataset downloads, and `OPENROUTER_API_KEY` in the process
environment or root `.env`. The runner creates its own ignored `.venv` and cache.
It does not use or modify the legacy implementation or its environment.

From the repository root:

```sh
# One task, one attempt, one container at a time; no automatic trial retries.
bench/terminal-bench/run.sh -i constraints-scheduling

# Three tasks, still sequential.
bench/terminal-bench/run.sh -l 3

# Full dataset, five attempts per task, sequential.
bench/terminal-bench/run.sh -k 5

# Prepare the exact source/runtime/dependency snapshot without inference.
bench/terminal-bench/run.sh --prepare-only

# Run a specified committed revision (default: HEAD).
BENCH_COMMIT=9068e913 bench/terminal-bench/run.sh -i constraints-scheduling
```

Default model: `deepseek/deepseek-v4-flash`, catalog connection
`openrouter-deepseek-flash`. The workspace routine uses the selected catalog's
output allowance (8,192 for that connection). Model selection is checked both
against the catalog and against actual outgoing SDK requests. Another model
requires a matching existing catalog connection:

```sh
BERRY_BENCH_CONNECTION=openrouter-haiku \
  BENCH_MODEL=anthropic/claude-haiku-4.5 \
  bench/terminal-bench/run.sh -i constraints-scheduling

# Explicitly select DeepSeek V4.1 Flash, which accepts images as well as text.
BERRY_BENCH_CONNECTION=openrouter-deepseek-v4.1-flash \
  BENCH_MODEL=deepseek/deepseek-v4.1-flash \
  bench/terminal-bench/run.sh -i chess-best-move
```

The V4.1 connection uses explicit high reasoning and a 65,536-token output
allowance, shared by reasoning and visible output. Its first ten-task probe used
8,192 and exposed a main-model truncation before any visible answer. The updated
allowance follows DeepSeek's documented thinking default; it changes model
configuration, not the benchmark's task deadlines or call limits.

`BERRY_BENCH_CALLS` and `BERRY_BENCH_STEPS` set finite root budgets; defaults are
1,024 calls and 2,048 steps, shared with child executions. Tool concurrency is 2.
Harbor options follow the wrapper options: `-n` changes concurrent containers,
`-k` attempts, `-l` task count, `-i` the task-name filter, and `--job-name` names
the result directory. Run `--help` for the pinned Harbor CLI. Keep local
concurrency modest; the default is 1. No results are uploaded automatically.

`BERRY_BENCH_ASSEMBLY` selects the assembly under test. `workspace` (the default)
runs the workspace routine alone. `workspace-verify` and `workspace-verify-jev`
run `bundles/workspace-verify`: the same unchanged workspace routine, an observer
in a separate context, a decision over its findings by generation or by Jev
classification, and one repair. All positions share the task's deadline and the
root call and step budgets. An assembly that declares `openrouter-jev` keeps it
beside the selected generation connection; no other second model is accepted.

Compare assemblies with interleaved repetitions and report the outcome:

```sh
COMPARE_NAME=verify-a COMPARE_TASKS="cancel-async-tasks dna-assembly" COMPARE_REPEATS=5 COMPARE_CONCURRENCY=2 \
  BENCH_COMMIT=<committed revision> bench/terminal-bench/compare.sh
python3 bench/terminal-bench/compare.py verify-a
```

Each repetition runs every task once per assembly and the assembly order
rotates, because the upstream provider is not pinned and its behavior drifts
during a long comparison. When the same name is run again, a block whose Harbor
job has a `finished_at` is skipped and an unfinished block returns to Harbor
under the same job name; Harbor 0.23.0 keeps the trials that already have a
result and runs the others again. The report counts verifier rewards per
assembly and task, wall time, model calls and the machine's catalog cost
estimate from each trial's `summary.json`, and a permutation test of the pass
difference within tasks. It searches every retained history for the benchmark's
own repositories and site; a trial that reached them is listed and never counted
as a pass, and neither is a pass whose history cannot be read. That search is a filter for audit, not proof that the remaining
passes are independent.

## Pre-registered comparison: the one-routine agent against the checklist agent

Recorded on 2026-10-06 before the run `poc-tb21-main` started, so that the
analysis cannot be adjusted to the outcome.

- Arms: `workspace` and `workspace-checklist`, source commit c91fac5 (ref
  `refs/evals/prompt-or-chain-tb`), model DeepSeek V4.1 Flash, 36 repeats per
  task (360 judged trials per arm at most, which separates a difference of about
  ten percentage points at 80% power), interleaved blocks. Repeats 1-20 run as
  one invocation with four containers per block and repeats 21-36 as a
  continuation under the same name and commit with six containers; the extension
  to 36 was fixed on 2026-10-06 while the first block was still running, before
  any result was seen.
- Tasks: every task that three single-agent screening rounds (`poc-tb21-screen`,
  `-screen2`, `-screen3`, `-screen4`, `-screen5`) left with at least one pass and
  at least one failure among judged trials, plus `cancel-async-tasks` as a known
  partially solved control. `dna-assembly` is excluded: the composition's rules
  were derived from its failures. Ceiling and floor tasks are excluded because
  they cannot separate arms.
- Primary outcome: share of judged trials the verifier accepted, pooled over
  tasks; test: the permutation test within tasks in `compare.py`, two-sided,
  threshold 0.05. Secondary: pass^3 averaged over tasks, estimated cost per
  accepted trial, mean wall time.
- Exclusions, fixed in advance: a trial whose verifier could not start has no
  verdict and enters no count; an accepted trial whose history names the
  benchmark's repositories or site, or cannot be read, is not counted as a pass.
- No interim stopping: the repeat count does not change after results are seen.
- Supplementary analysis, declared now: trials of the same two arms, tasks and
  commit from `poc-tb21-heldout` (10 repeats, three arms) may be pooled with the
  main run; the primary analysis uses `poc-tb21-main` alone.

## Pre-registered comparison: the routed agent (fourth revision; stopped)

Recorded on 2026-10-06 before the run `poc-tb21-routed` started. Both arms are
agents built from the same workspace routine; they differ in how many routines
surround it. Stopped by hand at 18:34 UTC after 4 of 72 blocks (one-routine
agent 12 of 21 judged trials accepted, routed agent 8 of 20), with no
statistical claim: the traces of its three repairs showed the fourth revision's
observer and arbiter confirming, as literal defects, their own readings of
points the task leaves open, and the repairs undoing correct work on
`mteb-retrieve` (first attempt) and `protein-assembly` (second). The fifth
revision below answers that; its run supersedes this one.

- Arms: `workspace` and `workspace-routed`, the checklist composition whose repair
  policy three Jev classifications of the task text select (precision,
  protection of existing content, verifiability); source commit as recorded in
  the run's log, 36 repeats per task, interleaved blocks, eight containers per
  block. The run began with 20 repeats and four containers; it was stopped and
  restarted with these settings during its first block, before any trial of the
  routed arm had run, when the comparisons of the third revision
  (`poc-tb21-heldout`, 14 of 30 blocks; `poc-tb21-main`, 3 of 40) were stopped:
  their interim results had already shown that revision does not carry over, and
  the machine went to this run. Their trials stay in `results/` as recorded.
- Restarted once more after the routed arm's first two blocks (16 judged trials,
  9 accepted): the host's note on evaluation conduct, which prefixes every task,
  had made `classify_collateral` label every task `forbidden`, so the repair
  policy never left its conservative setting. The routed composition now strips
  that note before classifying, tells the classifiers the note is not the task,
  and settles each label by three votes. The routed arm's blocks from before the
  fix were discarded as made with a defective input; the single agent's first
  block was kept, since its code did not change.
- Tasks: the ten tasks of `poc-tb21-main`, so the two compositions are compared on
  the same tasks against the same single agent.
- The classifiers were checked once before the run with `npm run eval:task-labels`
  against one reader's hand labels of 27 tasks: precision 23/27, collateral 27/27,
  verifiability 23/27 after one rewording of the label definitions. The hand
  labels are not ground truth, and the 27 include the ten tasks of the run.
- Outcome, test, exclusions and no-interim-stopping rule: as for `poc-tb21-main`.
- Amendment, recorded 2026-10-06 18:30 UTC after 4 of 72 blocks (22 single-agent
  trials then counted as judged, 20 routed): a trial whose agent could not run has no
  verdict and enters no count, for both arms alike. The agent could not run when
  its node process died without writing a summary, or when the model transport
  failed past the runtime's retries; `compare.py` names each such trial and the
  reason. Until this amendment such trials counted as failures of the arm, since
  the verifier had judged an untouched workspace. At the amendment the rule set
  five single-agent trials aside and none of the routed arm: three segmentation
  faults of the agent's node process between 15:04 and 15:17 UTC in the kept
  first block, the window in which three comparisons shared the host (the same
  window holds the only other three such faults, in `poc-tb21-heldout`), and two
  connection resets at 17:47 UTC during a network outage of about three minutes
  that also kept four verifiers of that block from starting. The repeat count is
  unchanged; the trials set aside are not replaced.

## Pre-registered comparison: the routed agent, fifth revision

Recorded on 2026-10-06 before the run `poc-tb21-rev5` started.

- Arms: `workspace`, the one-routine agent, and `workspace-routed` as revised:
  the work's account now ends with the readings it chose where the task's words
  or data left a point open; `list_decisions` records them; the arbiter
  (`arbitrate_reading`, replacing `arbitrate_literal`) sees the decisions and not
  the account's claims, and confirms a defect only where the task's own words fix
  the point, so a disagreement between the observer's reading and the work's is
  never repaired. The observer sees neither account nor decisions. The repair
  policy by labels is unchanged except that its literal-only setting is subsumed
  by the arbiter rule. Source commit as recorded in the run's log (ref
  `refs/evals/prompt-or-chain-tb`; the fourth revision stays at
  `refs/evals/prompt-or-chain-tb-run5`), model DeepSeek V4.1 Flash with Jev
  classifications, 36 repeats per task, interleaved blocks, eight containers per
  block.
- Tasks: the ten tasks of `poc-tb21-main` plus `dna-assembly`, the one further
  task the screening rounds left unstable (5 of 14 judged single-agent trials
  accepted across all recorded runs). `protein-assembly` and `mteb-retrieve` are
  the tasks whose failures the fifth revision was designed from; the nine others
  were not consulted. Primary outcome over all eleven; a secondary, declared now,
  over the nine non-design tasks measures transfer.
- The arbiter was checked once before the run with `npm run eval:arbiter-readings`
  on seven recorded findings (four open-point findings from the stopped run,
  three synthetic violations of fixed points): 7/7 verdicts as expected after one
  rewording; two further findings whose open point shows only through a recorded
  decision were set aside, since the recorded accounts predate the request for
  decisions. One smoke trial of the revised agent on `protein-assembly` preceded
  the run.
- Outcome, test, exclusions (including the amendment above on agents that could
  not run, in force from the start here) and no-interim-stopping rule: as for
  `poc-tb21-main`. Supplementary analysis, declared now: the one-routine agent's
  trials of the same tasks and commit lineage from `poc-tb21-routed` may be
  pooled with this run's; the primary analysis uses `poc-tb21-rev5` alone.

Stopping a comparison by hand leaves each interrupted trial's Docker Compose
network behind, and Docker's default address pools hold only about thirty such
networks: once they are used up, every new trial fails at environment start with
"all predefined address pools have been fully subnetted" and ends with neither a
summary nor a reward. After stopping a run, remove the networks of its trials
(`docker network ls --filter name=__env_default`, then `docker network rm`), or
enlarge `default-address-pools` in the Docker daemon configuration.
A block interrupted under one `COMPARE_CONCURRENCY` cannot continue under
another: Harbor refuses a job directory whose recorded config differs. Remove that
block's directory before running the same name with new settings; finished blocks
are unaffected.

Native model routines retry transient HTTP/connection failures at most three
times, respecting `Retry-After` or exponential backoff. Every retry is a separate
recorded model call under the original task budgets. SDK retries and Harbor
trial retries stay disabled; previously completed commands are not replayed.
Cancellation, deadline, permanent errors and interrupted streams stop retries.
See the [first-ten report](reports/2026-09-27-first10.md) for the run-by-run changes.

## Reproducibility and boundaries

- Harbor is pinned to **0.23.0**, with Python dependencies in `uv.lock`.
- TB2.1 is fetched into `datasets/` at
  `7131e4375048a0e408a8fb404b5f499d726b695b`; a changed cached dataset is refused.
  `BENCH_DATASET_PATH=/absolute/path/to/tasks` explicitly selects another local
  dataset. Such a run is not identified as the default pinned dataset.
- The runner reads source from `git archive` at the resolved `BENCH_COMMIT`
  (default `HEAD`). Uncommitted and untracked source cannot enter that snapshot.
  It records the exact commit, every included file's SHA-256 and the archive hash.
  Cache identity includes both the commit and source hash, so even identical
  runtime bytes in different commits retain the correct provenance.
  One source snapshot supplies both the host Python adapter and container runner.
  The renderer artifacts under `adapters/json-render/dist/`, which `npm run ui:build`
  writes into an ignored directory, are the exception: they come from the working
  tree, their hashes enter the manifest, and the adapter refuses a set that does
  not match the version in its own catalog. Build them before preparing.
  Legacy, datasets, credentials, user history and host `node_modules` are excluded.
- Node **24.20.0**, Linux x64, is checked against the official distribution's
  SHA-256 list, including cached downloads. Production dependencies are installed
  with `npm ci --omit=dev --ignore-scripts` from the frozen lockfile; the resulting
  archive is checked before each installation. The task container does not need
  to fetch Node or npm packages to install Berry.
- The host reads public task timeout configuration, respecting Harbor's override,
  cap and multiplier order. The recorded execution deadline reserves 10 seconds
  for cleanup. Missing task metadata is an error. The external Harbor deadline
  remains authoritative.
- Berry state is under `/logs/agent/berry`, outside the task workspace. Each trial
  starts fresh. Process shutdown uses the existing computer adapter. Commands
  receive an explicit environment without provider credentials; the container
  remains the filesystem/network isolation boundary.
- The adapter supplies the instruction without shell interpolation. It does not
  read verifier code or oracle solutions, and does not restart completed work
  with a benchmark-specific second-look prompt.
- Each invocation adds the same evaluation-integrity instruction prohibiting
  benchmark reference solutions, hidden tests and verifier tampering. This is
  agent policy, not a network sandbox: passing trajectories still require audit.
  A downloaded reference invalidates the local quality claim even if the raw
  verifier reward is 1. The original instruction remains in `task.json`; History
  records the actual combined input. This follows Terminal-Bench's
  [integrity policy](https://www.tbench.ai/news/leaderboard-integrity-update).

## Results and diagnosis

Jobs appear in `bench/terminal-bench/results/`. Each trial retains:

| Artifact | Meaning |
| --- | --- |
| `result.json`, `verifier/` | Harbor outcome and external reward |
| `agent/berry/manifest.json` | Source files, hashes, Node version and archive identity |
| `agent/berry/assembly.yaml`, `task.json` | Selected composition, model connection, task input and limits |
| `agent/berry/machine.sqlite` | Native accepted history, model requests, tool arguments/results and outcomes |
| `agent/berry/execution.json` | Machine and root execution IDs, written before execution |
| `agent/berry/summary.json` | Native outcome, observed dispatched models and recorded generation usage |
| `agent/berry/stdout.log`, `stderr.log` | Runner output and diagnostics |
| `agent/berry/process.json` | Host-observed process exit code, including abnormal termination; separate from the native outcome |
| `agent/berry/report.*.json` | Node diagnostic report when the runtime can produce one, excluding environment variables and network discovery |

Harbor receives token/cost totals only when every recorded generation supplies
the corresponding counter. Missing usage remains unknown. Deadline or runtime
failure is not relabeled as success. A native `completed` outcome means the
routine returned; only the verifier establishes the reward.

The launch shell waits for one Node process and records its exit without
restarting it. Missing `summary.json` leaves the native outcome unknown; it does
not discard available source/runtime and process evidence. Diagnostic reports
are enabled for fatal runtime errors and uncaught exceptions. Node does not
promise a report for every native signal crash; `process.json` can still record
the shell's observed exit code if the shell survives. See Node's
[diagnostic report contract](https://raw.githubusercontent.com/nodejs/node/v24.20.0/doc/api/report.md).
Once the finite host has closed its machine, processes and workspace, it flushes
its output synchronously and exits. Incidental library handles cannot keep the
finished process alive until Harbor's timeout. This does not release unresolved
external effects or overwrite their accepted outcomes.

Before each new inference, the ordinary native routine records and presents an
observation of remaining shared calls, steps and wall-clock time. Retries retain
the original request; child routines and compaction consume the same allowances.
The workspace composition uses this information to reserve time for artifacts
and verification. This does not increase task deadlines or prove task quality.

Inspect a downloaded history with the root CLI:

```sh
node clients/cli/main.ts inspect /absolute/path/to/trial/agent/berry/machine.sqlite
```

This integration does not yet export ATIF trajectories or support Harbor session
resume/handoff. Linux x64 is the supported container target. Process Tools are
bounded pipe sessions, not a PTY. The default V4 Flash connection is text-only;
the separately selected V4.1 Flash connection also declares image input. The
[next-ten report](reports/2026-09-27-next10.md) records the evaluated image task.
Benchmark quality and a full-suite score require actual evaluated attempts. The ordinary
workspace routine retains its port limits of 128 messages and 1 MiB; those are
additional bounds, independent of the root's call and step allowances.

The [2026-09-27 smoke report](reports/2026-09-27-smoke.md) records one real
`constraints-scheduling` attempt with reward 1. This is not a full-suite score.

## Checks and primary references

```sh
npm test -- tests/terminal-bench.test.ts
uv run --locked --project bench/terminal-bench python -m unittest discover -s bench/terminal-bench/tests -v
npm run check
```

Checked 2026-09-27: Harbor calls this contract an
[“installed agent”](https://www.harborframework.com/docs/agents), whose entry
points are `install` and `run`. The [TB2.1 repository](https://github.com/harbor-framework/terminal-bench-2-1)
owns task content; the [Harbor source](https://github.com/harbor-framework/harbor)
owns trial timeout and verification semantics. Node runtime bytes and checksums
come from the [official Node distribution](https://nodejs.org/dist/v24.20.0/).
