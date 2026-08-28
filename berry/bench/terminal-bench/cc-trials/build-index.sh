#!/usr/bin/env bash
# Build cc-trials/index.jsonl: one line per Hub trial of the leaderboard row —
# trial id, task name, trial name, reward, exception.
set -uo pipefail
cd "$(dirname "$0")/.."
. .venv/bin/activate
fetch() {
  harbor hub trial show "$1" --json 2>/dev/null | python3 -c "
import json,sys
try:
    d=json.load(sys.stdin)
except Exception:
    sys.exit(0)
print(json.dumps({
    'id': d.get('id'),
    'task': (d.get('task_name') or '').removeprefix('terminal-bench/'),
    'trial_name': d.get('trial_name'),
    'reward': ((d.get('verifier_result') or {}).get('rewards') or {}).get('reward'),
    'exception': (d.get('exception_info') or {}).get('exception_type'),
}))"
}
export -f fetch
xargs -a cc-trials/row-trial-ids.txt -P 8 -I{} bash -c 'fetch {}' > cc-trials/index.jsonl
echo "indexed: $(wc -l < cc-trials/index.jsonl)"
