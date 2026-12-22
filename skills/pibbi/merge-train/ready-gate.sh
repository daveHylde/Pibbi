#!/usr/bin/env bash
# Ready gate: decides what happens to a PR its author reports ready, without a model.
#   ready-gate.sh [--yes | --approved] <pr>
# Run from the repo's checkout. --yes is the user's override of the merge mode and of a hold (tingfinn's `e`); it never passes
# needs-human or a PR that is not ready. --approved is the user's approval in a verify round: it answers the merge mode's
# question, never a hold, and is kept in the train's state dir until the PR is queued. It covers the change the verify round started on: any other
# change gets needs-human back. One stdout line, its first word the outcome, and an exit code:
#   0 queued #N      CI green, no unresolved thread, the mode allows it: `gh pr merge <N> --squash --auto` ran
#   1 not-ready #N   lists the failing, pending or missing CI runs (ci-green.sh) and the unresolved thread count
#   3 decide #N      mailed herr-nilsson-<repo> `decide: merge #N? …`: mode none, or safe-only and a risky path
#   4 verify #N      the PR, its spec issue (branch spec/<n>-…) or an issue it closes has needs-human:
#                    run the verify round; nothing is queued, whatever the mode
#   5 held #N        it touches a path a `- hold: <path globs> <reason>` line in herr-nilsson's standing orders names;
#                    nothing is queued, whatever the mode
#   2                bad arguments, or gh, the queue or the mail failed, or the standing orders cannot be read
# The merge mode is merge_mode.mode in <agent dir>/herr-nilsson/<owner_repo>.decisions.json (<agent dir> is
# ${PI_CODING_AGENT_DIR:-~/.pi/agent}); no file or no mode reads as none. safe-only's risky paths are built in
# (risky below); deleted public API is not detected.
# The standing orders are <owner_repo>.orders.md beside it. A hold's globs are its leading words with a `/`, `*` or inner
# `.`; `*` crosses `/`, and a directory covers what is in it. A hold with no such word holds every PR.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mail="$here/../herr-nilsson/mail.sh"

usage() { echo "usage: ready-gate.sh [--yes | --approved] <pr>" >&2; exit 2; }
yes=0 approved=0 pr=""
while [ $# -gt 0 ]; do
  case $1 in
    --yes) yes=1 ;;
    --approved) approved=1 ;;
    [0-9]*) [ -z "$pr" ] || usage; pr=$1 ;;
    *) usage ;;
  esac
  shift
done
[ -n "$pr" ] || usage

# risky PATH: exit 0 when safe-only must ask about a PR touching PATH
risky() {
  case $1 in
    *[Mm]igrat*) ;;                                                                     # migrations
    .github/*|.gitlab-ci.yml|.circleci/*|.buildkite/*|*azure-pipelines*|*Jenkinsfile) ;; # CI config
    *infra/*|*deploy*|*Deploy*|*terraform/*|*.tf|*.tfvars|*.bicep|*k8s/*|*helm/*|*charts/*|*Dockerfile*|*docker-compose*|*compose.yml|*compose.yaml) ;; # infra/deploy
    *package.json|*package-lock.json|*yarn.lock|*pnpm-lock.yaml|*bun.lock|*bun.lockb|*go.mod|*go.sum|*Cargo.toml|*Cargo.lock) ;; # manifests, lockfiles
    *requirements*.txt|*pyproject.toml|*poetry.lock|*uv.lock|*Pipfile*|*Gemfile*|*.csproj|*.fsproj|*packages.lock.json) ;;
    *Directory.Packages.props|*Directory.Build.props|*[Nn]u[Gg]et.config|*pom.xml|*build.gradle*|*composer.json|*composer.lock|*flake.lock) ;;
    *[Aa]uth*|*[Ss]ecret*|*[Cc]redential*|*[Pp]assword*|*.env|*.env.*|*.pem|*.key) ;;    # auth, secrets
    *) return 1 ;;
  esac
}

# listable: exit 2 for a PR with more files than GitHub lists, 3000; it cuts the list there without an error.
listable() {
  [ "$(jq -r '.changedFiles // 0' <<<"$view")" -le 3000 ] || { echo "#$pr changes more files than GitHub lists (3000)" >&2; exit 2; }
}

# files_of: the PR's paths in $files, a renamed file's old one too. Not `gh pr diff`, which fails on a very large diff.
files_of() {
  listable
  files=$(gh api --paginate "repos/$repo/pulls/$pr/files?per_page=100" --jq '.[] | .filename, .previous_filename // empty') ||
    { echo "cannot list #$pr's files" >&2; exit 2; }
}

# change_of: a hash of the PR's diff without its line numbers: new work changes it; merging the base branch does so only
# when that touched the lines around the PR's own.
# GitHub sends no patch for a binary or very large file, so that file's blob counts instead.
change_of() {
  listable
  gh api --paginate "repos/$repo/pulls/$pr/files?per_page=100" --jq '.[] | [.filename, .previous_filename, .status,
    (if .patch then [.patch | split("\n")[] | select(startswith("@@") | not)] else .sha end)] | tojson' | sha256sum
}

# held_by HOLD FILES: exit 0 when the hold's text (after `- hold:`) covers one of FILES, one path a line
held_by() {
  local words word f globs=()
  read -ra words <<<"${1//\`/}"
  for word in "${words[@]}"; do
    word=${word%[,:;]}
    [[ $word == */* || $word == *'*'* || $word =~ [^.]\.[^.] ]] || break
    word=${word#./} word=${word#/} word=${word%/}
    # Braces, a list with no space, escapes and quotes would match nothing: hold rather than let a PR through.
    [[ -n $word && $word != *[{},\;\\\"\']* ]] || return 0
    word=${word//\[/\\[} word=${word//\(/\\(} # `[slug]` and `(auth)` are directory names here, not patterns
    globs+=("${word//'**/'/*}")           # `**/` is any number of directories, none included
  done
  [ ${#globs[@]} -gt 0 ] || return 0
  while read -r f; do
    for word in "${globs[@]}"; do
      # shellcheck disable=SC2053 # globs, on purpose
      [[ $f == $word || $f == $word/* ]] && return 0
    done
  done <<<"$2"
  return 1
}

repo=$(gh repo view --json nameWithOwner -q .nameWithOwner) && [ -n "$repo" ] || { echo "not a GitHub repo checkout" >&2; exit 2; }
# gh writes a usage hint on stderr when an agent calls `gh pr view`: its stderr is shown only when it fails.
errors=$(mktemp) || exit 2
trap 'rm -f "$errors"' EXIT
view=$(gh pr view "$pr" --json title,url,headRefName,labels,closingIssuesReferences,changedFiles 2>"$errors") ||
  { cat "$errors" >&2; echo "cannot read #$pr" >&2; exit 2; }

# An approval covers the change its verify round started on (recorded below) and outlives this run: a red check or a hold
# may keep the PR off the queue for now. A PR that no longer is that change gets needs-human back, before anything can queue it.
state="${XDG_STATE_HOME:-$HOME/.local/state}/merge-train/${repo//\//_}"
round=$state/verifying-$pr approval=$state/approved-$pr
flagged=""
if [ $approved = 1 ] || [ -e "$approval" ]; then
  change=$(change_of) || { echo "cannot read #$pr's change" >&2; exit 2; }
  verified=$approval
  [ $approved = 0 ] || verified=$round
  if [ "$change" = "$(cat "$verified" 2>/dev/null)" ]; then
    approved=1
    echo "$change" >"$approval" || { echo "cannot record #$pr's approval" >&2; exit 2; }
  else
    gh pr edit "$pr" --add-label needs-human >/dev/null || { echo "cannot label #$pr needs-human" >&2; exit 2; }
    rm -f "$approval"
    flagged="the PR (it is not the change the user verified)"
  fi
fi

# Ready: CI green (ci-green.sh's rule) and no unresolved review thread.
missing=()
ci=$("$here/ci-green.sh" "$pr" 2>&1)
case $? in
  0) ;;
  2) echo "${ci//$'\n'/, }" >&2; exit 2 ;; # gh failed: no verdict on CI
  *) missing+=("CI: ${ci//$'\n'/, }") ;;
esac
open=$(gh api graphql -F owner="${repo%/*}" -F name="${repo#*/}" -F number="$pr" -f query='
  query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100) { nodes { isResolved } } } }
  }' --jq '[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)] | length') || { echo "cannot read #$pr's review threads" >&2; exit 2; }
[ "$open" = 0 ] || missing+=("$open unresolved review threads")
if [ ${#missing[@]} -gt 0 ]; then
  msg=$(printf '%s; ' "${missing[@]}")
  echo "not-ready #$pr: ${msg%; }"
  exit 1
fi

# needs-human on the PR, its spec issue or an issue it closes: the user verifies it first, whatever the mode.
issues=$(jq -r '(.headRefName | capture("^spec/(?<n>[0-9]+)-").n // empty), .closingIssuesReferences[].number' <<<"$view" | sort -u)
[ -n "$flagged" ] || flagged=$(jq -r 'if any(.labels[]; .name == "needs-human") then "the PR" else empty end' <<<"$view")
for n in $issues; do
  labels=$(gh issue view "$n" --json labels -q '.labels[].name') || { echo "cannot read issue #$n" >&2; exit 2; }
  grep -qx needs-human <<<"$labels" && flagged="${flagged:+$flagged, }issue #$n"
done
if [ -n "$flagged" ]; then
  change=$(change_of) && mkdir -p "$state" && echo "$change" >"$round" || { echo "cannot record what #$pr's verify round checks" >&2; exit 2; }
  rm -f "$approval"
  echo "verify #$pr: needs-human on $flagged; run your verify round, nothing was queued"
  exit 4
fi

board="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson/${repo//\//_}"
decisions=$board.decisions.json
if [ $yes = 0 ] && [ -e "$board.orders.md" ]; then
  holds=$(sed -nE 's/^[-*] *hold: */hold: /p' "$board.orders.md") || { echo "cannot read the standing orders" >&2; exit 2; }
  [ -z "$holds" ] || files_of
  while read -r hold; do
    if [ -n "$hold" ] && held_by "${hold#hold:}" "$files"; then
      kept=""
      [ $approved = 0 ] || kept="its approval is kept, "
      echo "held #$pr: $hold; ${kept}nothing was queued"
      exit 5
    fi
  done <<<"$holds"
fi
mode=$(jq -r '.merge_mode.mode // "none"' "$decisions" 2>/dev/null) || mode=none
ask=""
if [ $yes = 0 ] && [ $approved = 0 ]; then
  case $mode in
    all) ;;
    safe-only)
      files_of
      hits=$(while read -r f; do [ -n "$f" ] && risky "$f" && echo "$f"; done <<<"$files" | paste -sd ' ')
      [ -z "$hits" ] || ask="safe-only, it touches $hits"
      ;;
    *) ask="mode ${mode}" ;;
  esac
fi

if [ -n "$ask" ]; then
  name=$(tr '[:upper:]' '[:lower:]' <<<"${repo#*/}")
  title=$(jq -r .title <<<"$view") url=$(jq -r .url <<<"$view")
  "$mail" send "herr-nilsson-$name" "decide: merge #$pr? $title $url: CI green, 0 unresolved threads; $ask" >/dev/null ||
    { echo "cannot mail herr-nilsson-$name" >&2; exit 2; }
  echo "decide #$pr: asked herr-nilsson-$name ($ask); wait for the yes, nothing was queued"
  exit 3
fi

gh pr merge "$pr" --squash --auto >/dev/null || { echo "gh pr merge $pr --squash --auto failed" >&2; exit 2; }
# A green PR can merge before the train's next poll: this marker makes the train track it, and so report the merge.
{ mkdir -p "$state" && : >"$state/queued-$pr"; } || echo "cannot tell the merge train about #$pr: its merge may go unreported" >&2
rm -f "$approval" "$round"
echo "queued #$pr: auto-merge on; the merge train lands it"
