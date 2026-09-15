#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [ -f ../../../.env ]; then
  set -a
  . ../../../.env
  set +a
fi
exec uv run --locked --project . python run.py "$@"
