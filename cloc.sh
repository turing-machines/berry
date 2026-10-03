#!/usr/bin/env bash
# Count the new implementation's own source, read through its git boundary, so
# ignored runtime state, dependencies, build products and local docs/research
# never enter the count. The protected legacy tree under berry/ (with its Cloud
# submodule) is left out whole. What git tracks but nobody here wrote by hand is
# left out too: lockfiles, benchmark reports, test fixture data and the pinned
# A2UI schemas. Counted: TypeScript, JavaScript, Python, shell, C#, HTML, CSS,
# YAML, JSON configuration and Markdown.
set -euo pipefail

cd "$(dirname "$0")"

# Paths that are data or products, never our code: a report is what a bench
# wrote, a fixture is what a test reads, a pinned schema is its publisher's.
excluded() {
  case "$1" in
    package-lock.json|*/package-lock.json|*/uv.lock) return 0 ;;
    bench/*/reports/*) return 0 ;;
    */fixtures/*.json) return 0 ;;
    adapters/a2ui/schema/*) return 0 ;;
  esac
  return 1
}

FILES=()
while IFS= read -r -d '' path; do
  [[ -f "$path" ]] || continue
  excluded "$path" && continue
  case "$path" in
    *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs|*.py|*.sh|*.cs|*.html|*.css|*.yml|*.yaml|*.json|*.md)
      FILES+=("$path")
      ;;
  esac
done < <(git ls-files --cached --others --exclude-standard -z -- . ':!berry')

if (( ${#FILES[@]} == 0 )); then
  echo "No project source files found" >&2
  exit 1
fi

IGNORED=$(mktemp)
trap 'rm -f "$IGNORED"' EXIT
CLOC_ARGS=(
  --timeout 0
  --skip-uniqueness
  # The list above is text by construction; a source file whose regexes hold control characters is still source.
  --read-binary-files
  --force-lang=JavaScript,cjs
)

cloc "${CLOC_ARGS[@]}" --ignored="$IGNORED" "$@" "${FILES[@]}"
# A file cloc could not read is named, never silently dropped from the count.
if grep -q ":" "$IGNORED" 2>/dev/null; then echo; echo "Not counted by cloc:"; grep ":" "$IGNORED"; fi

echo
echo "Code lines by subsystem:"
cloc "${CLOC_ARGS[@]}" --by-file --csv --quiet "${FILES[@]}" 2>/dev/null |
  awk -F, '
    $1 != "language" && $2 != "" && $1 != "SUM" {
      n = split($2, part, "/")
      top = (n == 1) ? "(root)" : part[1]
      code[top] += $5
      total += $5
    }
    END {
      for (name in code) printf "%8d  %s\n", code[name], name | "sort -rn"
      close("sort -rn")
      printf "%8d  total\n", total
    }'
