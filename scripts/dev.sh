#!/usr/bin/env bash
# Dev stack: the berry server and the Expo web app in one terminal.
# `npm run dev` starts both; `npm run dev:fresh` resets the machine first.
# The web app is a DIAL: `npm run dev -- --no-web` (or BERRY_WEB=off)
# starts the server alone — testing the desktop shell needs no second
# glass ringing beside it. Every child dies with this script, so a
# rerun never meets a busy port.
set -euo pipefail
cd "$(dirname "$0")/.."

# The flag wins over the environment, the environment (shell or .env)
# over the default (on) — resolved below, after .env loads.
FRESH=0
FLAG_WEB=""
for arg in "$@"; do
  case "$arg" in
    --fresh) FRESH=1 ;;
    --no-web) FLAG_WEB=off ;;
    --web) FLAG_WEB=on ;;
    *)
      echo "unknown flag: ${arg} (known: --fresh, --web, --no-web)" >&2
      exit 1
      ;;
  esac
done

# Load .env (KEY=value lines) without overriding what the caller already
# exported: the shell environment wins over the file.
if [[ -f .env ]]; then
  while IFS= read -r line; do
    [[ "$line" =~ ^[[:space:]]*# || ! "$line" =~ = ]] && continue
    key="${line%%=*}"
    [[ -n "${!key:-}" ]] && continue
    export "${key}=${line#*=}"
  done < .env
fi

# Development runs LOUD: nobody has to guess where a run went wrong. The
# caller's LOG still wins, so `LOG=info,model.openrouter=trace npm run dev`
# narrows it (§18.4).
export LOG="${LOG:-debug}"

export PORT="${PORT:-4400}"
APP_PORT="${APP_PORT:-8081}"
export BERRY_DIR="${BERRY_DIR:-.}"
export EXPO_PUBLIC_BERRY_URL="http://127.0.0.1:${PORT}"
WEB="${FLAG_WEB:-${BERRY_WEB:-on}}"

if [[ -z "${BERRY_MODEL:-}" ]]; then
  echo "BERRY_MODEL is not set" >&2
  exit 1
fi
if [[ -z "${OPENROUTER_API_KEY:-}" && -z "${OPENAI_API_KEY:-}" ]]; then
  echo "OPENROUTER_API_KEY (or OPENAI_API_KEY) is not set" >&2
  exit 1
fi

# Machine-lived state — records/, blobs/ — is .berry; the workspace sits
# beside it as workspace/. A fresh machine resets both: workspace files
# whose blocks died with the record would otherwise stand orphaned.
if [[ "$FRESH" == "1" ]]; then
  rm -rf "${BERRY_DIR}/.berry" "${BERRY_DIR}/workspace"
  echo "machine reset: removed ${BERRY_DIR}/.berry and ${BERRY_DIR}/workspace"
fi

# A previous run that died without cleanup may still hold the ports —
# but only this repo's own processes are fair game: a stranger on the
# port is named and the run refuses instead of killing it.
# lsof exits nonzero on a free port; that is the good case, not an error.
# With the web dial off, port APP_PORT is not ours to claim — a web
# glass the user runs separately stands untouched.
ports=("$PORT")
if [[ "$WEB" == "on" ]]; then ports+=("$APP_PORT"); fi
repo_dir="$(pwd)"
for port in "${ports[@]}"; do
  for pid in $(lsof -ti:"$port" -sTCP:LISTEN 2>/dev/null || true); do
    cmd="$(ps -o args= -p "$pid" 2>/dev/null || true)"
    if [[ "$cmd" == *"$repo_dir"* || "$cmd" == *"composition/main.ts"* || "$cmd" == *"expo start"* ]]; then
      kill "$pid" 2>/dev/null || true
    else
      echo "port ${port} is held by pid ${pid} (${cmd:-unknown command}), which is not this repo's dev stack." >&2
      echo "Stop it yourself, or run with a different PORT/APP_PORT." >&2
      exit 1
    fi
  done
done

if [[ "$WEB" == "on" && ! -d clients/glass/node_modules ]]; then
  (cd clients/glass && npm install)
fi

# The recall embedder: self-hosted TEI declared in infra/docker-compose.yml.
# The preflight probes it, raises what is down, waits bounded — and
# answers on stdout the URL recall should use; empty means the built-in
# trigram card. An explicitly empty BERRY_EMBED_URL opts out of the
# container entirely; a caller-set URL is honored and never fought over.
BERRY_EMBED_URL="$(node scripts/infra.ts || true)"
if [[ -n "${BERRY_EMBED_URL}" ]]; then
  export BERRY_EMBED_URL
else
  unset BERRY_EMBED_URL
fi

# TERM (then KILL) a child and its whole descendant tree — `kill 0`
# once took this script with the group, so the terminal restore below
# raced its own death and a late Metro line scribbled past the prompt.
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
  # A bounded drain, outlasting the server's own 8s shutdown cap:
  # survivors get KILL — nothing may outlive this script and write into
  # the shell after the prompt returns.
  deadline=$((SECONDS + 10))
  while (( SECONDS < deadline )); do
    live=0
    for p in $pids; do
      if kill -0 "$p" 2>/dev/null; then live=1; fi
    done
    if (( live == 0 )); then break; fi
    sleep 0.1
  done
  for p in $pids; do kill_tree "$p" KILL; done
  wait 2>/dev/null || true
  # LAST, once every child is gone: hand the terminal back sane — a
  # child that died mid-raw-mode once left the shell echoing arrows
  # as a literal ^[[A.
  if [[ -t 0 ]]; then stty sane 2>/dev/null || true; fi
}
trap cleanup EXIT INT TERM HUP

node composition/main.ts &
server_pid=$!

until curl -sf "http://127.0.0.1:${PORT}/heads" >/dev/null; do
  if ! kill -0 "$server_pid" 2>/dev/null; then
    echo "berry server failed to start" >&2
    exit 1
  fi
  sleep 0.3
done

# The attach host — the USER'S side of the attach road (§12.8) — is
# STRICTLY OPT-IN: a hosting client may announce itself only when the
# user asked for it. Auto-started, it stood in ANNOUNCEMENTS beside
# the desktop shell's own offer, the model lawfully copied its
# "external-browser", and a native WSL Chromium opened outside the
# desktop the user was actually looking at (live tape 2026-08-15;
# not the first bypass — its profile held a dozen orphaned tabs).
# BERRY_ATTACH_HOST=on starts it; absent or anything else, the offer
# does not exist and the desktop's announcement is the only channel.
if [[ "${BERRY_ATTACH_HOST:-}" == "on" ]]; then
  node clients/attach-host/main.mjs --machine "http://127.0.0.1:${PORT}" &
fi

echo
echo "  berry server: http://127.0.0.1:${PORT}"
if [[ "$WEB" == "on" ]]; then
  echo "  app:          http://localhost:${APP_PORT}"
else
  echo "  app:          off (--web or BERRY_WEB=on to serve it)"
fi
echo

if [[ "$WEB" != "on" ]]; then
  # Server-only: the desktop shell (or any other glass) is the surface.
  wait "$server_pid"
  exit 0
fi

# Expo runs in the background so `wait` (interruptible, unlike a foreground
# child) lets the trap fire the moment a signal lands. Its stdin is
# DETACHED: with a TTY it flips the terminal into raw mode and a killed
# child never restores it — every exit then echoed arrow keys as ^[[A.
# The app is driven from the browser; expo's keyboard shortcuts are not
# part of this flow.
(cd clients/glass && npx expo start --web --port "$APP_PORT" < /dev/null) &
wait $!
