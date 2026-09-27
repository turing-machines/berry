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
