#!/usr/bin/env bash
# Count the project's own source: the public runtime (this repository) and the
# Cloud (its own repository under cloud/), each read through its git boundary,
# so ignored runtime state, dependencies, build products, releases and research
# never enter the count. What git tracks but nobody wrote by hand is left out
# too: lockfiles, generated files, benchmark reports and results, measurement
# data and datasets. Counted: TypeScript, JavaScript, Python, shell, SQL, HTML,
# CSS, YAML, JSON configuration and Markdown, plus extensionless scripts.
set -euo pipefail

cd "$(dirname "$0")"

# The two repositories: the runtime at the root, the Cloud under cloud/.
REPOS=(".")
[[ -e cloud/.git ]] && REPOS+=("cloud")

# Paths that are data or products, never our code: a report is what a bench
# wrote, a measurement is what a probe recorded, a dataset is what we test on.
excluded() {
  case "$1" in
    package-lock.json|*/package-lock.json) return 0 ;;
    *.lock|*.lockfile|*/uv.lock) return 0 ;;
    *.generated.*|*.min.js|*.min.css) return 0 ;;
    bench/*/reports/*|bench/*/results/*|bench/*/datasets/*|bench/*/cc-trials/*/*) return 0 ;;
    cloud/docs/measurements/*|cloud/docs/economics/*.json|cloud/docs/economics/*.csv) return 0 ;;
    */fixtures/*.json|*/__snapshots__/*) return 0 ;;
  esac
  return 1
}

FILES=()
for repo in "${REPOS[@]}"; do
  prefix=""; [[ "$repo" != "." ]] && prefix="$repo/"
  while IFS= read -r -d '' file; do
    path="$prefix$file"
    [[ -f "$path" ]] || continue
    excluded "$path" && continue
    case "$path" in
      *.ts|*.tsx|*.cts|*.mts|*.js|*.jsx|*.mjs|*.cjs|*.py|*.sh|*.ps1|*.sql|*.html|*.css|*.yml|*.yaml|*.json|*.md)
        FILES+=("$path")
        ;;
      *)
        name=${path##*/}
        if [[ "$name" != *.* ]] && IFS= read -r first < "$path" && [[ "$first" == '#!'* ]]; then
          FILES+=("$path")
        fi
        ;;
    esac
  done < <(git -C "$repo" ls-files --cached --others --exclude-standard -z)
done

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
  --script-lang=JavaScript,node
  --force-lang=JavaScript,cjs
  --force-lang=TypeScript,cts
  --force-lang=TypeScript,mts
)

cloc "${CLOC_ARGS[@]}" --ignored="$IGNORED" "$@" "${FILES[@]}"
# A file cloc could not read is named, never silently dropped from the count.
if grep -q ":" "$IGNORED" 2>/dev/null; then echo; echo "Not counted by cloc:"; grep ":" "$IGNORED"; fi

echo
echo "Code lines by subsystem (the Cloud by its own parts):"
cloc "${CLOC_ARGS[@]}" --by-file --csv --quiet "${FILES[@]}" 2>/dev/null |
  awk -F, '
    $1 != "language" && $2 != "" && $1 != "SUM" {
      path = $2
      n = split(path, part, "/")
      if (n == 1) top = "(root)"
      else if (part[1] == "cloud") top = (n == 2) ? "cloud" : "cloud/" part[2]
      else top = part[1]
      code[top] += $5
      total += $5
      if (part[1] == "cloud") cloud += $5; else runtime += $5
    }
    END {
      for (name in code) printf "%8d  %s\n", code[name], name | "sort -rn"
      close("sort -rn")
      printf "%8d  runtime (berry)\n%8d  cloud\n%8d  total\n", runtime, cloud, total
    }'
