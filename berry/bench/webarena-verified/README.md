# Berry on WebArena-Verified

[WebArena-Verified](https://github.com/ServiceNow/webarena-verified) supplies 812
tasks, the versioned dataset and deterministic evaluators. This adapter pins
version 1.2.3 and its Python dependencies in `uv.lock`. Berry runs its production
Composition, complete shell seed, browser tool, MCP client, pinned Playwright MCP
and shared PageProtocol. The benchmark page host uses Playwright to record HAR
with embedded response bodies and restore authenticated state. It is a headless
evaluation host, not the Desktop/Electron host; this does not measure Desktop
rendering or human input arbitration.

## Prepare

Requirements: Linux, Node 24+, installed root npm dependencies, working
bubblewrap, Docker, `uv`, Chromium and model credentials as for Terminal-Bench.
The launcher loads `../../../.env`, without writing provider keys to artifacts.

```sh
# From the repository root; list tasks without Docker or inference.
bash bench/webarena-verified/run.sh --list --site shopping_admin -l 5

# Prepare only the sites you intend to run. Images can be large.
docker pull am1n3e/webarena-verified-shopping_admin
# Other image suffixes: shopping, reddit, gitlab, wikipedia, map.

# If Chromium is not installed for the locked Playwright dependency:
node node_modules/playwright/cli.js install chromium
```

`BENCH_CHROMIUM=/absolute/path/to/chrome` selects an existing executable. Default
URLs and the benchmark's test accounts are in `config.example.json`. To change
them, copy it to ignored `config.json` and pass `--config`. Managed URLs must be
`http://127.0.0.1:<port>` plus the path the benchmark templates: `/admin` for
shopping_admin, so `__SHOPPING_ADMIN__` starts the agent in the admin and its
`/admin/...` requests derender for the network evaluator. The runner owns only containers named
`berry_webarena_<site>` and recreates each required container **before every
attempt**, restoring its image state. This deliberately discards earlier task
mutations in those benchmark containers. It leaves the last containers running
for inspection. Remove them explicitly with `docker rm -f berry_webarena_<site>`.

Wikipedia and Map additionally require the upstream data setup, before selecting
their tasks:

```sh
cd bench/webarena-verified
uv run --locked webarena-verified env setup init --site wikipedia --data-dir ./data/wikipedia
uv run --locked webarena-verified env setup init --site map --data-dir ./data/map
```

Wikipedia's directory is resolved relative to the config file; Map uses the
upstream prepared volumes. See the [official environment setup](https://servicenow.github.io/webarena-verified/environments/).
Use dedicated benchmark volumes, not application data. Map's prepared data
volumes persist across container recreation; the suite's map tasks are navigation
and retrieval. This adapter does not promise database restoration for custom
mutation tasks on those volumes.

## Run

Commit the harness and any changes being evaluated first. Like Terminal-Bench,
the job installs `git archive` of one selected commit, including its worker and
seed, and requires the installed npm lockfile to match that revision. Uncommitted
runtime edits do not enter a run. Docker image IDs are pinned at job start.
The launcher and Python lockfile must also match the pinned revision. Extracted
runtime snapshots live under `.berry/webarena-runtimes/` for the job's duration,
outside the agent-hidden benchmark results directory, so installed seed/MCP
executables remain accessible; the job removes its snapshot when it ends.

```sh
bash bench/webarena-verified/run.sh --site shopping_admin -l 3
bash bench/webarena-verified/run.sh -i 0 -i 1 -k 3 -m berry/minimax-m3
bash bench/webarena-verified/run.sh --timeout 1200 --commit HEAD --output /absolute/path/to/new-job
# All 812 tasks, once, after preparing every site:
bash bench/webarena-verified/run.sh
```

`--site` is repeatable and selects tasks whose sites are all in the chosen set.
`-i` selects task IDs; `-l` limits the resulting selection. `-k` repeats independent
attempts, with fresh Memory, workspace, authentication and site reset each time.
Runs are sequential and a local lock excludes simultaneous jobs on these shared
containers. The model defaults to `BENCH_MODEL` or `berry/minimax-m3`.
`--timeout` defaults to 900 seconds of agent time; `BERRY_STEPS` defaults to 256.
Other model/context settings use production defaults and explicit environment
overrides. No second-look continuation or verifier feedback is injected.

The task input contains only the objective, start URLs, site names and a response
format contract. The agent chooses its own task type and success/error status.
The contract is one paragraph common to every site, the response schema in
words, followed by a paragraph per site of the task with the facts that site's
evaluator expects and its pages do not state (`facts` in `task.ts`); a task on
another site never sees them, and the harness itself knows no site.
Expected answers, evaluator configuration, recordings, other attempts and the
adapter itself, including its archived copy with the test accounts, are hidden
from its Computer filesystem. The agent uses normal browser tools;
UI sign-ins are prepared before the agent clock and excluded from the HAR; the
Magento admin signs in through the benchmark's auto-login header, `username:password`
on every admin request, which the recorded HAR therefore carries.
The worker declares the benchmark's response schema as the root frame's returns
contract, so the machine itself refuses a return that is not that JSON, naming the
contract, and the model returns again; words before the JSON stand as the return's
notes, the value alone is the answer; the runner reads it as that JSON object and
repairs nothing. Before the model's first generation the worker prepares the
scene through the composition's prelude: the machine itself reads the browser-work
skill, opens the first start URL and takes the page's snapshot, and the three
receipts stand in the window as machine-initiated invocations.
A malformed answer, incomplete recording or infrastructure failure remains a
zero in the reported denominator and is also identified as an error.

## Results and validation

Ignored `results/<job>/` contains:

- `manifest.json`: Berry commit/tree, lockfile hash, benchmark version/dataset
  hash, actual Docker image IDs, Node/Chromium versions, model, bounds and task IDs.
- `<attempt>/<task>/`: full `.berry` Memory, workspace, `berry.log`, `berry.out`,
  `answer.txt`, Berry `summary.json`, per-session HAR recordings, merged
  `network.har`, `agent_response.json`, official `eval_result.json`, `result.json`.
- `summary.json`: success rate over **all attempts**, successes, errors and rows.
  Repeated attempts are averaged; this is not pass@k.

This is Berry's harness score on the official tasks and grader. Compare lab
numbers only with matching task versions, interface, prompts, budgets and repeat
policy. The task contract uses Berry's browser instructions, not a lab's scaffold.

```sh
uv run --locked --project bench/webarena-verified python -m unittest discover -s bench/webarena-verified/tests
node --test bench/webarena-verified/tests/browser.test.mjs
node_modules/.bin/tsc -p bench/webarena-verified
npm run check
```

The local browser witness submits an invented form through Berry's real MCP/CDP
path and checks captured request and response bodies. Python witnesses use the
official evaluator on invented tasks, test rejection of wrong mutations, pinned
installation, answer isolation, HAR merging and error accounting. They incur no
model usage and are not a WebArena score.
