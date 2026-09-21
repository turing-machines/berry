#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# The private checkout owns Cloud development. Standalone OSS needs no private repository.
if [[ "${1:-}" == --local ]]; then
  shift
  exec bash scripts/dev-local.sh "$@"
fi
if [[ ! -f cloud/scripts/dev.ts ]]; then
  exec bash scripts/dev-local.sh "$@"
fi
# Everything the stack says from here on is kept in logs/cloud.log under its time, whoever reads the terminal.
exec > >(node scripts/dev-log.ts cloud) 2>&1
mkdir -p cloud/.runtime
exec 9>cloud/.runtime/dev.lock
if ! flock --exclusive --nonblock 9; then
  echo 'dev: another Cloud development stack is running; stop it first' >&2
  exit 1
fi
node scripts/arch-check.ts
npm run build
if [[ ! -d cloud/node_modules ]]; then npm --prefix cloud ci --ignore-scripts; fi
npm --prefix clients/desktop run renderer
# Saving a Cloud source (or rebuilding the public dist) stops the composition, keeps its data and starts it again in
# place; the worker image is rebuilt only when its sources changed. Public runtime edits need `npm run build` first.
# The launcher runs the local acoustic and ASR workers once `scripts/dev-audio.sh` has provisioned them, and composes
# the Cloud's speech routes from the pair it has seen answer; no file carries their addresses.
# A phone plugged into this computer reaches the Cloud on its own loopback; the link holds that road through replugs
# and adb restarts, and ends with the supervisor. It lets go of the stack's lock, which is the supervisor's alone.
# Its second road is the call relay the launcher runs two ports up, since a call's sound is UDP and the road is TCP.
node scripts/phone-link.ts "${CLOUD_DEV_PORT:-8788}" "$(( ${CLOUD_DEV_PORT:-8788} + 2 ))" 9>&- &
exec node --env-file-if-exists=../.env cloud/scripts/dev-watch.ts "$@"
