#!/usr/bin/env bash
# Compare benchmark assemblies on the same tasks. Each repetition runs every
# selected task once per assembly, and the assembly order rotates between
# repetitions, so no assembly always meets the unpinned provider first.
# Harbor writes a job's result.json when the job starts and sets finished_at when
# it ends, so only finished_at marks a finished block. A finished block is
# skipped; an unfinished one goes back to Harbor under the same job name, which
# keeps its trials that have a result and runs the others again.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
: "${COMPARE_NAME:?Set COMPARE_NAME to a new name for this comparison}"
: "${COMPARE_TASKS:?Set COMPARE_TASKS to space-separated task names}"
# COMPARE_CONCURRENCY bounds the containers of one block; the default runs every task of the block at once.
repeats=${COMPARE_REPEATS:-5}
read -r -a assemblies <<< "${COMPARE_ASSEMBLIES:-workspace workspace-verify workspace-verify-jev}"
read -r -a tasks <<< "$COMPARE_TASKS"
filters=()
for task in "${tasks[@]}"; do filters+=(-i "$task"); done
finished() {
  python3 -c 'import json, sys; sys.exit(0 if json.load(open(sys.argv[1])).get("finished_at") else 1)' "results/$1/result.json" 2> /dev/null
}
for ((repeat = 1; repeat <= repeats; repeat++)); do
  for ((offset = 0; offset < ${#assemblies[@]}; offset++)); do
    assembly=${assemblies[$(((repeat - 1 + offset) % ${#assemblies[@]}))]}
    job="$COMPARE_NAME-$assembly-r$repeat"
    if finished "$job"; then echo "skip $job: finished"; continue; fi
    echo "start $job $(date -u +%FT%TZ)"
    BERRY_BENCH_ASSEMBLY=$assembly ./run.sh "${filters[@]}" -n "${COMPARE_CONCURRENCY:-${#tasks[@]}}" --job-name "$job" || echo "block $job exited with $?"
  done
done
echo "finished $COMPARE_NAME $(date -u +%FT%TZ)"
