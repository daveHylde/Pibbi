#!/usr/bin/env bash
# What a PR must wait for before it is queued, without a model. The ready gate and the merge train run it.
#   order.sh [--first] <pr>
# --first stops at the first PR to wait for. MERGE_TRAIN_REPO is the repo's owner/name when the caller has read it.
# Run from the repo's checkout. An `- order: #A #B [live: <system>] <reason>` line in herr-nilsson's standing orders
# (<agent dir>/herr-nilsson/<owner_repo>.orders.md, <owner_repo> being what `forge repo key` prints) lands its PRs in that order: its leading `#n` words, commas allowed.
# A line that names no PR orders nothing. <pr> waits for an earlier PR of a line that can land soon (open, not a draft,
# not needs-human, not conflicting, no failed check, no unresolved review thread) and shares a file with it, or whose
# line says `live:`. One a `- hold:` line covers cannot land soon either, unless it has auto-merge on. Stdout: `after #A (shares <files>), #B (live: <system>)`, empty when there is nothing to wait for.
# Exit 2 when the orders or the forge cannot be read.
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/pr-lib.sh"
first=0
[ "${1:-}" != --first ] || { first=1; shift; }
[[ $# -eq 1 && $1 =~ ^[0-9]+$ ]] || { echo "usage: order.sh [--first] <pr>" >&2; exit 2; }
pr=$1

repo=${MERGE_TRAIN_REPO:-$("$forge" repo view --json nameWithOwner -q .nameWithOwner)} && [ -n "$repo" ] || { echo "not a GitHub or Gitea repo checkout" >&2; exit 2; }
key=$("$forge" repo key "$repo") && [ -n "$key" ] || { echo "cannot work out what $repo's files are named by" >&2; exit 2; }
orders="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson/$key.orders.md"
[ -e "$orders" ] || exit 0
lines=$(sed -nE 's/^[-*] *order: *//p' "$orders") || { echo "cannot read the standing orders" >&2; exit 2; }
holds=$(sed -nE 's/^[-*] *hold: *//p' "$orders") || { echo "cannot read the standing orders" >&2; exit 2; }

# The earlier PRs of the lines naming this one, and the live system of those a `live:` line names.
earlier=()
declare -A live=()
while read -r line; do
  read -ra words <<<"${line//[,\`]/ }"
  before=() i=0
  while [[ ${words[i]:-} =~ ^#([0-9]+)$ ]]; do
    [ "${BASH_REMATCH[1]}" != "$pr" ] || break
    before+=("${BASH_REMATCH[1]}")
    i=$((i + 1))
  done
  [ "${words[i]:-}" = "#$pr" ] || continue
  while [[ ${words[i]:-} =~ ^#[0-9]+$ ]]; do i=$((i + 1)); done
  for n in "${before[@]}"; do
    [[ " ${earlier[*]} " == *" $n "* ]] || earlier+=("$n")
    [ "${words[i]:-}" != live: ] || live[$n]=${words[i + 1]:-unnamed}
  done
done <<<"$lines"
[ ${#earlier[@]} -gt 0 ] || exit 0

errors=$(mktemp) || exit 2
trap 'rm -f "$errors"' EXIT
# view_of N: what order.sh reads about PR N, into $view
view_of() {
  view=$("$forge" pr view "$1" --json state,isDraft,mergeable,autoMergeRequest,labels,headRefName,changedFiles 2>"$errors") ||
    { cat "$errors" >&2; echo "cannot read #$1" >&2; exit 2; }
}

mine="" waits=""
for n in "${earlier[@]}"; do
  view_of "$n"
  jq -e '.state == "OPEN" and (.isDraft | not) and .mergeable != "CONFLICTING" and all(.labels[]?; .name != "needs-human")' \
    <<<"$view" >/dev/null || continue
  if [ -n "${live[$n]:-}" ]; then
    why="live: ${live[$n]}"
  else
    theirs=$(files_of "$n" "$(jq -r '.changedFiles // 0' <<<"$view")") || exit 2
    if [ -z "$mine" ]; then
      other=$view
      view_of "$pr"
      mine=$(files_of "$pr" "$(jq -r '.changedFiles // 0' <<<"$view")") || exit 2
      view=$other
    fi
    shared=$(comm -12 <(sort -u <<<"$mine") <(sort -u <<<"$theirs") | paste -sd ' ')
    [ -n "$shared" ] || continue
    why="shares $shared"
  fi
  # A hold (unless it is queued: the user passed the hold), a failed check, an open thread or needs-human: it is passed.
  if [ -n "$holds" ] && jq -e '.autoMergeRequest == null' <<<"$view" >/dev/null; then
    [ -z "${live[$n]:-}" ] || theirs=$(files_of "$n" "$(jq -r '.changedFiles // 0' <<<"$view")") || exit 2
    while read -r hold; do
      ! held_by "$hold" "$theirs" || continue 2
    done <<<"$holds"
  fi
  if ! buckets=$("$forge" pr checks "$n" --json bucket -q '.[].bucket' 2>"$errors"); then
    [ -n "$buckets" ] || grep -q 'no checks reported' "$errors" || { cat "$errors" >&2; echo "cannot read #$n's checks" >&2; exit 2; }
  fi
  ! grep -qxE 'fail|cancel' <<<"$buckets" || continue
  open=$(open_threads "$n") || exit 2
  [ "$open" = 0 ] || continue
  flagged=$(needs_human "$n" "$view") || exit 2
  [ -z "$flagged" ] || continue
  waits="${waits:+$waits, }#$n ($why)"
  [ $first = 0 ] || break
done
[ -z "$waits" ] || echo "after $waits"
