#!/usr/bin/env bash
# Dev stack: the berry server and the Expo web client in one terminal.
# `npm run dev` starts both; `npm run dev:fresh` erases the selected machine directory first.
# The web client is a DIAL: `BERRY_WEB=off npm run dev` (or --no-web)
# starts the server alone — the flag wins over the environment.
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
PORT="${BERRY_PORT:-8787}"
if [[ "$FRESH" == 1 ]]; then
  case "$DIR" in
    ""|/|"$PWD") echo "refusing unsafe BERRY_DIR: ${DIR:-empty}" >&2; exit 1 ;;
  esac
  rm -rf "$DIR"
  echo "fresh: erased ${DIR}"
fi

export LOG="${LOG:-info}" # development runs loud; the caller's LOG still wins
export LOG_FILE="${LOG_FILE:-$DIR/berry.log}" # the same structured lines survive beside the machine

# the layer rules are the architecture: a dev stack refuses to start over a breach
node scripts/arch-check.ts

# A previous run that died without cleanup may still hold the port — but
# only this repo's own processes are fair game: a stranger is named and
# the run refuses instead of killing it.
repo_dir="$PWD"
for pid in $(lsof -ti:"$PORT" -sTCP:LISTEN 2>/dev/null || true); do
  cmd="$(ps -o args= -p "$pid" 2>/dev/null || true)"
  if [[ "$cmd" == *"$repo_dir"* || "$cmd" == *"main.ts"* ]]; then
    kill "$pid" 2>/dev/null || true
  else
    echo "port ${PORT} is held by pid ${pid} (${cmd:-unknown}), not this dev stack — stop it or set BERRY_PORT." >&2
    exit 1
  fi
done

# TERM (then KILL) a child and its whole descendant tree — launchers may
# spawn grandchildren, and killing only the job leader leaves one holding
# the port and the terminal.
kill_tree() {
  local pid="$1" sig="$2" child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do kill_tree "$child" "$sig"; done
  kill -s "$sig" "$pid" 2>/dev/null || true
}

cleanup() {
  trap - EXIT INT TERM HUP
  local pids p live deadline
  pids="$(jobs -p)"
  for p in $pids; do kill_tree "$p" TERM; done
  # bounded drain: survivors get KILL — nothing outlives this script and
  # writes into the shell after the prompt returns
  deadline=$((SECONDS + 8))
  while ((SECONDS < deadline)); do
    live=0
    for p in $pids; do
      if kill -0 "$p" 2>/dev/null; then live=1; fi
    done
    ((live == 0)) && break
    sleep 0.1
  done
  for p in $pids; do kill_tree "$p" KILL; done
  wait 2>/dev/null || true
  # LAST, once every child is gone: hand the terminal back sane — a child
  # dying mid-raw-mode leaves the shell echoing arrows as ^[[A
  if [[ -t 0 ]]; then stty sane 2>/dev/null || true; fi
}
trap cleanup EXIT INT TERM HUP

BERRY_DIR="$DIR" node main.ts &
if [[ "$WEB" != off ]]; then
  # Expo's stdin is DETACHED: with a TTY it flips the terminal into raw
  # mode and a killed child never restores it. The app is driven from the
  # browser.
  (cd clients/app && npx expo start --web </dev/null) &
fi
wait || true
