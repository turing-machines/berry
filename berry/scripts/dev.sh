#!/usr/bin/env bash
# Dev stack: the berry server and the Expo web client in one terminal.
# `npm run dev` starts both; `npm run dev:fresh` erases the selected machine directory first.
# The web client is a DIAL: `BERRY_WEB=off npm run dev` (or --no-web)
# starts the server alone — the flag wins over the environment.
# Every child dies with this script — a rerun never meets a busy port.
# Secrets load inside the server (installation .env as fallback, never printed).
set -euo pipefail
cd "$(dirname "$0")/.."

# Composition reads the installation .env one directory above this source
# tree. The dev launcher needs only the three projection dials before the
# process exists; the rest remain composition's authority.
if [[ -f ../.env ]]; then
  while IFS= read -r line; do
    [[ "$line" =~ ^[[:space:]]*# || ! "$line" =~ = ]] && continue
    key="${line%%=*}"
    key="${key//[[:space:]]/}"
    case "$key" in
      BERRY_RECALL_URL|BERRY_RECALL_PORT|BERRY_EMBED_URL)
        if ! [[ -v "$key" ]]; then export "$key=${line#*=}"; fi
        ;;
    esac
  done < ../.env
fi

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
if ! [[ -v BERRY_RECALL_URL || -v BERRY_RECALL_PORT ]]; then
  export BERRY_RECALL_PORT=7787
fi
if [[ -n "${BERRY_RECALL_URL:-}" && -n "${BERRY_RECALL_PORT:-}" && "${BERRY_RECALL_PORT}" != off ]]; then
  echo "set either BERRY_RECALL_URL or BERRY_RECALL_PORT, not both" >&2
  exit 1
fi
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
ports=("$PORT")
if [[ "${BERRY_RECALL_PORT:-off}" != off && -z "${BERRY_RECALL_URL:-}" ]]; then ports+=("$BERRY_RECALL_PORT"); fi
for port in "${ports[@]}"; do
  for pid in $(lsof -ti:"$port" -sTCP:LISTEN 2>/dev/null || true); do
    cmd="$(ps -o args= -p "$pid" 2>/dev/null || true)"
    if [[ "$cmd" == *"$repo_dir"* || "$cmd" == *"main.ts"* || "$cmd" == *"indexer/main.ts"* ]]; then
      kill "$pid" 2>/dev/null || true
    else
      echo "port ${port} is held by pid ${pid} (${cmd:-unknown}), not this dev stack — stop it or choose another port." >&2
      exit 1
    fi
  done
done

# The semantic projector is derived infrastructure. Development enables its
# local door by default, reuses a healthy embedder, raises a missing one, and
# restarts only a demonstrably wedged container. Empty output selects the
# deterministic projector; a transient TEI outage never changes its identity.
if [[ "${BERRY_RECALL_PORT:-off}" != off && -z "${BERRY_RECALL_URL:-}" ]]; then
  embed_url="$(node scripts/infra.ts || true)"
  if [[ -n "$embed_url" ]]; then
    export BERRY_EMBED_URL="$embed_url"
  else
    unset BERRY_EMBED_URL
  fi
fi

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

# CRASH-only supervision: the record is durable and restart restores the
# head, so an abnormal death of the host process (a V8 segfault, an OOM
# kill, an uncaught host fault) is answered by relaunch, never by a dead
# terminal. A graceful exit (status 0) ends the loop; abnormal exits
# relaunch with capped backoff, each restart named out loud.
supervise() {
  local delay=1 status
  while :; do
    BERRY_DIR="$DIR" node main.ts && break
    status=$?
    echo "machine exited abnormally (status ${status}) — restarting in ${delay}s; the record stands at ${DIR}" >&2
    sleep "$delay" || break
    if ((delay < 30)); then delay=$((delay * 2)); fi
  done
}
supervise &
if [[ "$WEB" != off ]]; then
  # Expo's stdin is DETACHED: with a TTY it flips the terminal into raw
  # mode and a killed child never restores it. The app is driven from the
  # browser.
  (cd clients/app && npx expo start --web </dev/null) &
fi
wait || true
