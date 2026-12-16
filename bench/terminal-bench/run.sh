#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
exec node ../../scripts/workload.ts -- uv run --locked --python 3.12 python -m berry_terminal_bench.run "$@"
