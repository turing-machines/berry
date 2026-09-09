#!/usr/bin/env bash
# Berry on Terminal-Bench, locally (Docker running; keys in the environment or ../../../.env).
#   bench/terminal-bench/run.sh [-m berry/minimax-m3] [-l 3] [-k 1] [extra harbor flags]
# BENCH_DATASET selects a registry dataset (name@version); BENCH_DATASET_PATH
# selects a local dataset directory instead and wins when both are set.
set -euo pipefail
cd "$(dirname "$0")"
[ -f ../../../.env ] && set -a && . ../../../.env && set +a
[ -d .venv ] || { uv venv --python 3.12 .venv && . .venv/bin/activate && uv pip install -e .; }
. .venv/bin/activate
# The job pins its commit at launch: every trial installs the same tree, whatever HEAD becomes while the job runs
# (round f of 2026-09-09 mixed three commits because each trial archived HEAD at its own install).
export BENCH_COMMIT="${BENCH_COMMIT:-$(git rev-parse --short HEAD)}"
echo "berry commit ${BENCH_COMMIT}"
if [ -n "${BENCH_DATASET_PATH:-}" ]; then
  dataset=(-p "$BENCH_DATASET_PATH")
else
  dataset=(-d "${BENCH_DATASET:-terminal-bench@2.0}")
fi
harbor run "${dataset[@]}" --agent-import-path berry_terminal_bench:BerryAgent -m "${BENCH_MODEL:-berry/minimax-m3}" --jobs-dir ./results "$@"
