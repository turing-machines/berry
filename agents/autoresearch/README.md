# Berry Autoresearch

Autoresearch experiments with one tracked text file at a time. You supply a goal and a benchmark. The agent measures the current Git commit, proposes an edit, and tests it in a fresh worktree. A passing change with a strictly better score becomes the starting point for the next attempt.

## Try the included example

Follow the [development setup](../../CONTRIBUTING.md) and the [repository evaluation prerequisites](../../evals/README.md). From the repository root on Linux, run

```sh
npm run eval -- run evals/scenarios/autoresearch.ts
```

The example creates a temporary Git repository and measures the size of a sum function in bytes. A controlled model proposes three edits. The agent keeps a shorter implementation that still adds correctly, rejects a smaller one that always returns zero, and discards a larger implementation that passes the check. The expected result is one passing evaluation. [Scenario and grader](../../evals/scenarios/autoresearch.ts)

## Example use cases

| Goal | File to change | What to measure |
| --- | --- | --- |
| Lower Berry Code's running cost | [Coding instructions](../code/assistant.md) | Minimize the total billed USD for a fixed batch of tasks while requiring working patches, passing tests and read-only reviews when requested. Record input, cached, reasoning and output tokens separately. |
| Improve task titling | [Title routine](../code/title.md) | Maximize concise, accurate titles on a fixed set of multi-turn transcripts while returning `null` for confirmations and minor follow-ups. |
| Improve session orchestration | [Berry Code coordinator](../code/main.mjs) | Minimize round-trip latency and unnecessary model calls across one-shot prompts, mid-turn clarifications and background session watches. |
| Classify support tickets more accurately | [Triage classifier](../../examples/business/support-triage/priority.md) | Maximize correct urgency labels on a fixed set of tickets. Include confirmed incidents, ambiguous reports, and scheduled changes. |

## Run an experiment with a model

This POSIX example works in a new Git repository. The goal is to shorten the [Echo routine](../../examples/echo/MAIN.mjs) while keeping its greeting. Running the experiment sends the candidate source to that provider and may incur charges. Use an isolated environment for model-generated changes. The check executes the edited file.

Start at the Berry root in a fresh POSIX shell with Git and the pinned Node version on your path. Start a dedicated host with the trial repository as its workspace.

```sh
agent="$PWD/agents/autoresearch"
trial=$(mktemp -d)
cp examples/echo/MAIN.mjs "$trial/"
cd "$trial"
git init -q
git add MAIN.mjs
git -c user.name=Example -c user.email=example@example.invalid commit -qm "Record baseline"
export BERRY_CONFIG_DIR=$(mktemp -d)
berry runtime use local
berry runtime start --port 0 --workspace "$trial"
```

Configure a generation model in this profile with `berry runtime models generation`. In the same shell, run the experiment.

```sh
berry run "$agent" --persist --json --input - <<'JSON'
{
  "goal": "Reduce the number of bytes while preserving the named echo function and its greetings.",
  "target": "MAIN.mjs",
  "check": ["node", "--permission", "--allow-fs-read=MAIN.mjs", "--input-type=module", "-e", "import {echo} from './MAIN.mjs'; if (echo({name:'Ada'}).message !== 'Hello, Ada!') process.exit(1)"],
  "benchmark": ["node", "-e", "console.log('bytes:', require('node:fs').statSync('MAIN.mjs').size)"],
  "metric": "bytes",
  "direction": "min",
  "attempts": 2
}
JSON
berry runtime stop
```

Read the final `outcome` event. Its result includes `baseline` and `best` with the commit and score, a session `branch` and the outcome of each attempt. A model can finish without improving the baseline. Use `git diff HEAD BRANCH` in the trial directory with the reported branch name to inspect what changed.

Use `check` to enforce correctness before each measurement. Each command runs at the root of a fresh worktree and must exit successfully. The benchmark must print one numeric line for the selected metric, for example `bytes: 225`. Use `max` for a metric such as defects found. For model-driven benchmarks, repeat the comparison on held-out tasks before merging an experiment branch. [Evaluation guide](../../docs/evaluations.md)
