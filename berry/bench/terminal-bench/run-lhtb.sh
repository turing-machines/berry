#!/usr/bin/env bash
# Berry on Long-Horizon Terminal-Bench (LHTB, arXiv 2607.08964), locally: the
# continue-until-timeout loop on Harbor 0.22 (src/berry_terminal_bench/lhtb.py).
#   bench/terminal-bench/run-lhtb.sh [-i task]... [-n 2] [extra harbor flags]
# BENCH_MODEL selects the catalog model, BENCH_AGENT a stock harbor agent (oracle)
# instead of Berry, BENCH_DATASET_PATH another task directory.
set -euo pipefail
cd "$(dirname "$0")"
[ -f ../../../.env ] && set -a && . ../../../.env && set +a
. .venv/bin/activate
export HB_VERIFIER_FEEDBACK_MODE="${HB_VERIFIER_FEEDBACK_MODE:-binary}"
export LHTB_CHECKPOINT_INTERVAL_SEC="${LHTB_CHECKPOINT_INTERVAL_SEC:-1800}"
export DOCKER_DEFAULT_PLATFORM="${DOCKER_DEFAULT_PLATFORM:-linux/amd64}"
if [ -n "${BENCH_AGENT:-}" ]; then
  agent=(-a "$BENCH_AGENT")
else
  agent=(--agent-import-path berry_terminal_bench:BerryAgent -m "${BENCH_MODEL:-berry/minimax-m3}")
fi
python -m berry_terminal_bench.lhtb run -p "${BENCH_DATASET_PATH:-datasets/lhtb/tasks}" "${agent[@]}" --jobs-dir ./results "$@"
