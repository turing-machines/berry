#!/usr/bin/env bash
# Count project source lines with cloc.
# --vcs=git counts only git-tracked files, so build artifacts,
# node_modules/, .berry/ and workspace/ are excluded by construction.
# package-lock.json files are tracked but generated, so excluded explicitly.
# Extensionless files (seed tool entrypoints) are node scripts; .cjs is JavaScript.
set -euo pipefail

cd "$(dirname "$0")/.."

CLOC_ARGS=(--vcs=git --timeout 0 --not-match-f='^package-lock\.json$'
           --lang-no-ext=JavaScript --force-lang=JavaScript,cjs)

cloc "${CLOC_ARGS[@]}" "$@" .

echo
echo "Code lines by subsystem:"
cloc "${CLOC_ARGS[@]}" --by-file --csv --quiet . 2>/dev/null |
  awk -F, '
    NR > 1 && $2 != "" && $1 != "SUM" {
      sub(/^\.\//, "", $2)
      top = ($2 ~ /\//) ? substr($2, 1, index($2, "/") - 1) : "(root)"
      code[top] += $5; total += $5
    }
    END {
      for (t in code) printf "%8d  %s\n", code[t], t | "sort -rn"
      close("sort -rn")
      printf "%8d  total\n", total
    }'
