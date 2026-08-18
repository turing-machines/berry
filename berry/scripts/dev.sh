#!/usr/bin/env bash
# Dev stack: the berry door and the Expo web client in one terminal.
# `npm run dev` starts both; `npm run dev:fresh` erases the tape first.
# The web client is a DIAL: `BERRY_WEB=off npm run dev` (or --no-web)
# starts the door alone — the flag wins over the environment.
# Every child dies with this script — a rerun never meets a busy port.
# Keys load inside the server (repo-root .env as fallback, never printed).
set -euo pipefail
cd "$(dirname "$0")/.."

FRESH=0
WEB="${BERRY_WEB:-on}"
for arg in "$@"; do
  case "$arg" in
    --fresh) FRESH=1 ;;
    --no-web) WEB=off ;;
    --web) WEB=on ;;
    *)
      echo "unknown flag: ${arg} (known: --fresh, --web, --no-web)" >&2
      exit 1
      ;;
  esac
done

DIR="${BERRY_DIR:-$PWD/.berry}"
if [[ "$FRESH" == 1 ]]; then
  rm -rf "$DIR"
  echo "fresh: erased ${DIR}"
fi

trap 'kill $(jobs -p) 2>/dev/null || true' EXIT INT TERM

BERRY_DIR="$DIR" npx tsx server/main.ts &
if [[ "$WEB" != off ]]; then
  (cd clients/app && npx expo start --web) &
fi
wait
