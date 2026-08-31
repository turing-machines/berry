#!/usr/bin/env bash
# Count only the project's tracked or non-ignored source code, JSON, and
# Markdown. Git is the ownership boundary: ignored runtime state, dependencies,
# build products, benchmark results, and desktop releases cannot enter the
# count. Lockfiles are versioned but generated, so they are excluded explicitly.
set -euo pipefail

cd "$(dirname "$0")"

FILES=()
while IFS= read -r -d '' file; do
  [[ -f "$file" ]] || continue
  case "$file" in
    package-lock.json|*/package-lock.json)
      ;;
    *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs|*.py|*.sh|*.json|*.md)
      FILES+=("$file")
      ;;
    *)
      name=${file##*/}
      if [[ "$name" != *.* ]] && IFS= read -r first < "$file" && [[ "$first" == '#!'* ]]; then
        FILES+=("$file")
      fi
      ;;
  esac
done < <(git ls-files --cached --others --exclude-standard -z)

if (( ${#FILES[@]} == 0 )); then
  echo "No project source files found" >&2
  exit 1
fi

CLOC_ARGS=(
  --timeout 0
  --skip-uniqueness
  --script-lang=JavaScript,node
  --force-lang=JavaScript,cjs
)

cloc "${CLOC_ARGS[@]}" "$@" "${FILES[@]}"

echo
echo "Code lines by subsystem:"
cloc "${CLOC_ARGS[@]}" --by-file --csv --quiet "${FILES[@]}" 2>/dev/null |
  awk -F, '
    $1 != "language" && $2 != "" && $1 != "SUM" {
      top = ($2 ~ /\//) ? substr($2, 1, index($2, "/") - 1) : "(root)"
      code[top] += $5
      total += $5
    }
    END {
      for (name in code) printf "%8d  %s\n", code[name], name | "sort -rn"
      close("sort -rn")
      printf "%8d  total\n", total
    }'
