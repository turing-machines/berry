#!/usr/bin/env bash
# Count implementation, test/eval code and declarative configuration in the new
# tree and Cloud. Markdown counts only when it defines a Native routine/template.
# Exclude development prose, recorded evidence, data and generated/vendor files,
# even when Git tracks them. The protected legacy tree under berry/ stays out.
# Use --list-files to inspect the exact selection without running cloc.
set -euo pipefail

cd "$(dirname "$0")"

REPOS=(".")
[[ -e cloud/.git ]] && REPOS+=("cloud")

# Apply directory exclusions at every depth, including inside the Cloud repo.
excluded() {
  case "/$1" in
    */docs/*|*/research/*|*/reports/*|*/artifacts/*|*/.artifacts/*|*/evidence/*) return 0 ;;
    */node_modules/*|*/dist/*|*/coverage/*|*/generated/*|*/vendor/*) return 0 ;;
    */.agents/*|*/.codex/*|*/.claude/*|*/.berry/*|*/.state/*|*/.data/*) return 0 ;;
    */fixtures/*.json) return 0 ;;
    */adapters/a2ui/schema/*) return 0 ;;
  esac
  return 1
}

# Native Markdown has a named definition in its opening YAML frontmatter.
# This includes prompt fragments and JavaScript bodies, but not README/AGENTS,
# reports, or fenced examples in ordinary documentation.
native_source() {
  awk '
    { sub(/\r$/, "") }
    NR == 1 { if ($0 != "---") exit; next }
    $0 == "---" { closed = 1; exit }
    /^name:[[:space:]]*[^[:space:]#]/ { named = 1 }
    END { exit !(closed && named) }
  ' "$1"
}

FILES=()
for repo in "${REPOS[@]}"; do
  prefix=""
  [[ "$repo" != "." ]] && prefix="$repo/"
  while IFS= read -r -d '' file; do
    path="$prefix$file"
    [[ -f "$path" ]] || continue
    excluded "$path" && continue
    case "$path" in
      *.md) native_source "$path" || continue ;;
      *.json)
        # Reviewed configuration inputs only; arbitrary JSON is data, not code.
        # In particular, lockfiles, fixture snapshots and report inventories
        # must not become source merely because they were committed.
        case "$path" in
          package.json|*/package.json|tsconfig*.json|*/tsconfig*.json|clients/app/app.json) ;;
          components/model-server/service/models.json|components/webrtc/native-build/inputs.json) ;;
          deploy/turn/component.example.json|deploy/turn/staging.json) ;;
          cloud/deploy/hosted-models.json|cloud/deploy/gemini-billing/audit.example.json) ;;
          *) continue ;;
        esac
        ;;
      *.ts|*.tsx|*.mts|*.cts|*.js|*.jsx|*.mjs|*.cjs|*.py|*.sh|*.ps1|*.cs|*.sql|*.html|*.css|*.yml|*.yaml|Dockerfile|*/Dockerfile|CMakeLists.txt|*/CMakeLists.txt) ;;
      *)
        # Script sources need not have an extension (e.g. evals/host/docker).
        [[ "${path##*/}" != *.* ]] || continue
        IFS= read -r first_line < "$path" || continue
        [[ "$first_line" =~ ^\#!.*(python|bash|sh|node) ]] || continue
        ;;
    esac
    FILES+=("$path")
  done < <(git -C "$repo" ls-files --cached --others --exclude-standard -z -- . ':!berry')
done

if (( ${#FILES[@]} == 0 )); then
  echo "No project source files found" >&2
  exit 1
fi

if [[ "${1:-}" == --list-files ]]; then
  printf '%s\n' "${FILES[@]}"
  exit 0
fi

IGNORED=$(mktemp)
trap 'rm -f "$IGNORED"' EXIT
CLOC_ARGS=(
  --timeout 0
  --skip-uniqueness
  # The list above is text by construction; a source file whose regexes hold control characters is still source.
  --read-binary-files
  --force-lang=JavaScript,cjs
  --force-lang=TypeScript,mts
  --force-lang=TypeScript,cts
)

cloc "${CLOC_ARGS[@]}" --ignored="$IGNORED" "$@" "${FILES[@]}"
# A file cloc could not read is named, never silently dropped from the count.
if grep -q ":" "$IGNORED" 2>/dev/null; then echo; echo "Not counted by cloc:"; grep ":" "$IGNORED"; fi

echo
cloc "${CLOC_ARGS[@]}" --by-file --csv --quiet "${FILES[@]}" 2>/dev/null |
  awk -F, '
    # Test code lives beside implementations as well as in dedicated trees.
    # Include the older standalone verification entrypoints and their fixtures;
    # ordinary build, deployment and operator scripts remain project code.
    function verification(path) {
      return path ~ /(^|\/)(tests|__tests__|evals|bench|fixtures)\// \
        || path ~ /\.(test|spec)\.[^/]+$/ \
        || path ~ /(^|\/)(test_[^/]+\.py|[^/]+_test\.py)$/ \
        || path ~ /^clients\/app\/scripts\// \
        || path ~ /(^|\/)scripts\/(test|arch-check)\.ts$/ \
        || path ~ /^scripts\/([^/]+-(live|ui|stress|eval)|eval|eval-nightly|evaluation-windows|development-product|dev-check|video-studio-(inspect|run))\.ts$/ \
        || path ~ /^scripts\/cloud-probe\// \
        || path ~ /^cloud\/scripts\/[^/]+-(fixture|acceptance)\.[^/]+$/ \
        || path ~ /^cloud\/scripts\/(host-turn-(native|subject)|host-density|host-network-probe|qualify-thin-storage|web-smoke|dev-supplier|mail-restore-check)\.[^/]+$/
    }
    $1 != "language" && $2 != "" && $1 != "SUM" {
      n = split($2, part, "/")
      top = (n == 1) ? "(root)" : part[1]
      code[top] += $5
      if (verification($2)) { checks[top] += $5; check_total += $5 }
      else { project[top] += $5; project_total += $5 }
      total += $5
    }
    END {
      print "Code lines by purpose:"
      printf "%8d  project (including Cloud and clients)\n", project_total
      printf "%8d  tests and evaluations\n", check_total
      printf "%8d  total\n", total
      print "\nCode lines by subsystem:"
      printf "%8s  %11s  %8s  %s\n", "project", "tests/evals", "total", "subsystem"
      for (name in code) printf "%8d  %11d  %8d  %s\n", project[name], checks[name], code[name], name | "sort -k3,3nr"
      close("sort -k3,3nr")
      printf "%8d  %11d  %8d  %s\n", project_total, check_total, total, "total"
    }'
