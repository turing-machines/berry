#!/usr/bin/env bash
# Dev stack: the berry server and the Expo web app in one terminal.
# `npm run dev` starts both; `npm run dev:fresh` resets the machine first.
# Every child dies with this script, so a rerun never meets a busy port.
set -euo pipefail
cd "$(dirname "$0")/.."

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

# Development runs LOUD: the whole point of the dev stack is that nobody
# has to guess where a run went wrong. The caller's LOG still wins, so
# `LOG=trace npm run dev` or `LOG=info,llm.openrouter=trace` narrows it.
export LOG="${LOG:-debug}"

BERRY_PORT="${BERRY_PORT:-4626}"
APP_PORT="${APP_PORT:-8081}"
# Everything machine-related lives under .berry: records/, blobs/, workspace/.
BERRY_DATA="${BERRY_DATA:-.berry}"
export BERRY_WORKSPACE="${BERRY_WORKSPACE:-${BERRY_DATA}/workspace}"
export EXPO_PUBLIC_BERRY_URL="http://127.0.0.1:${BERRY_PORT}"

if [[ -z "${OPENROUTER_API_KEY:-}" ]]; then
  echo "OPENROUTER_API_KEY is not set" >&2
  exit 1
fi

if [[ "${1:-}" == "--fresh" ]]; then
  rm -rf "$BERRY_DATA"
  echo "machine reset: removed ${BERRY_DATA}"
fi

# A previous run that died without cleanup may still hold the ports.
# lsof exits nonzero on a free port; that is the good case, not an error.
for port in "$BERRY_PORT" "$APP_PORT"; do
  lsof -ti:"$port" -sTCP:LISTEN 2>/dev/null | xargs -r kill || true
done

mkdir -p "$BERRY_WORKSPACE"
if [[ ! -d app/node_modules ]]; then
  (cd app && npm install)
fi

cleanup() {
  trap - EXIT INT TERM HUP
  kill 0 2>/dev/null || true
}
trap cleanup EXIT INT TERM HUP

BERRY_HOST="${BERRY_HOST:-127.0.0.1}" BERRY_PORT="$BERRY_PORT" BERRY_DATA="$BERRY_DATA" node composition/main.ts &
server_pid=$!

until curl -sf "http://127.0.0.1:${BERRY_PORT}/info" >/dev/null; do
  if ! kill -0 "$server_pid" 2>/dev/null; then
    echo "berry server failed to start" >&2
    exit 1
  fi
  sleep 0.3
done

echo
echo "  berry server: http://127.0.0.1:${BERRY_PORT}"
echo "  app:          http://localhost:${APP_PORT}"
echo

# Expo runs in the background so `wait` (interruptible, unlike a foreground
# child) lets the trap fire the moment a signal lands; stdin is inherited,
# so expo's interactive keys still work.
(cd app && npx expo start --web --port "$APP_PORT") &
wait $!
