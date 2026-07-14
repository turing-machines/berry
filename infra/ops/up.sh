#!/bin/sh
# Stand the ops eye: the fleet token lands in a file (prometheus reads
# credentials from files, never env), then the stack rises.
#
#   FLEET_TOKEN=... sh infra/ops/up.sh
set -eu
cd "$(dirname "$0")"
: "${FLEET_TOKEN:?set FLEET_TOKEN — the same bearer the fleet's /fleet and /metrics doors hold}"
printf '%s' "$FLEET_TOKEN" > fleet-token
chmod 600 fleet-token
docker compose -f compose.yaml up -d
echo "ops: prometheus on 127.0.0.1:9909, alertmanager on 127.0.0.1:9910 — point alertmanager.yml's webhook somewhere real"
