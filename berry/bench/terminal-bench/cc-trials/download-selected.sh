#!/usr/bin/env bash
# Download the selected Hub trials (one per berry-failed task) into cc-trials/.
set -uo pipefail
cd "$(dirname "$0")/.."
. .venv/bin/activate
python3 -c "
import json
sel=json.load(open('cc-trials/selection.json'))
for task,t in sorted(sel.items()): print(t['id'])
" | xargs -P 4 -I{} harbor hub trial download {} -o cc-trials 2>&1 | grep -viE 'progress|download' | head -20
ls -d cc-trials/*__*/ | wc -l
