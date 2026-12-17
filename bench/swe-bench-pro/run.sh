#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
exec node scripts/workload.ts -- uv run --project bench/terminal-bench --locked --python 3.12 python bench/swe-bench-pro/run.py "$@"
