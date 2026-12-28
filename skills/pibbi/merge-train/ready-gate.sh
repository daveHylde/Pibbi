#!/usr/bin/env bash
# Ready gate: decides what happens to a PR its author reports ready, without a model.
#   ready-gate.sh [--approved <change>] <pr>
# Run from the repo's checkout. --approved is the user's approval in a verify round, <change> the id that round's `verify`
# line gave: it is kept in the train's state dir, and a PR that is another change by then, or later, gets needs-human back.
# One stdout line, its first word the outcome, and an exit code:
#   0 queued #N      ready: `forge pr merge <N> --squash --auto` ran for the head whose CI is green, with a message that
#                    skips no CI; in a repo with auto-merge off that merged it at once, and the line says so
#   1 not-ready #N   lists the failing, pending or missing CI runs (ci-green.sh), the unresolved thread count, a
#                    conflict with the base branch, that it is a draft or labelled on-hold or merge-later, and, with auto-merge off in the repo, any
#                    other merge state that keeps it from merging at once
#                    (a branch rule's block is named only when nothing else is missing)
#   4 verify #N      the PR, an issue it closes or its spec issue (branch spec/<n>-…) has needs-human, or just got it back:
#                    run the verify round; nothing is queued. A closed issue is read in its own repo;
#                    owner/repo#n names one elsewhere
#   2                bad arguments, or forge or the queue failed
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/pr-lib.sh"

usage() { echo "usage: ready-gate.sh [--approved <change>] <pr>" >&2; exit 2; }
approved="" pr="" head=""
while [ $# -gt 0 ]; do
  case $1 in
    --approved) [[ ${2:-} =~ ^[0-9a-f]{12}$ ]] || usage; approved=$2; shift ;;
    [0-9]*) [ -z "$pr" ] || usage; pr=$1 ;;
    *) usage ;;
  esac
  shift
done
[ -n "$pr" ] || usage

# change_of: a hash of the PR's diff without its line numbers: new work changes it; merging the base branch does so only
# when that touched the lines around the PR's own.
# A binary file, and on GitHub a very large one, comes with no patch: that file's blob counts instead.
change_of() {
  listable "$pr" "$(jq -r '.changedFiles // 0' <<<"$view")"
  "$forge" api --paginate "repos/$repo/pulls/$pr/files?per_page=100" --jq '.[] | [.filename, .previous_filename, .status,
    (if .patch then [.patch | split("\n")[] | select(startswith("@@") | not)] else .sha end)] | tojson' | sha256sum | cut -c1-12
}

repo=$("$forge" repo view --json nameWithOwner -q .nameWithOwner) && [ -n "$repo" ] || { echo "not a GitHub or Gitea repo checkout" >&2; exit 2; }
key=$("$forge" repo key "$repo") && [ -n "$key" ] || { echo "cannot work out what $repo's files are named by" >&2; exit 2; }
state="${XDG_STATE_HOME:-$HOME/.local/state}/merge-train/$key"
# gh writes a usage hint on stderr when an agent calls `gh pr view`: its stderr is shown only when it fails.
errors=$(mktemp) || exit 2
trap 'rm -f "$errors"' EXIT
read_view() {
  view=$("$forge" pr view "$pr" --json headRefName,baseRefName,isDraft,mergeable,mergeStateStatus,labels,changedFiles 2>"$errors") ||
    { cat "$errors" >&2; echo "cannot read #$pr" >&2; exit 2; }
}
read_view

# An approval outlives this run, a red check and a pull from the train. The PR no longer being the approved change
# puts needs-human back, before anything can queue it.
approval=$state/approved-$pr
flagged=""
if [ -n "$approved" ] || [ -e "$approval" ]; then
  change=$(change_of) || { echo "cannot read #$pr's change" >&2; exit 2; }
  if [ "$change" = "${approved:-$(cat "$approval")}" ]; then
    approved=$change
    { mkdir -p "$state" && echo "$change" >"$approval"; } || { echo "cannot record #$pr's approval" >&2; exit 2; }
  else
    "$forge" pr edit "$pr" --add-label needs-human >/dev/null || { echo "cannot label #$pr needs-human" >&2; exit 2; }
    flagged="the PR (it is not the change the user approved)"
  fi
fi

# Ready: CI green (ci-green.sh's rule), no unresolved review thread, no conflict, not a draft, no on-hold or
# merge-later label, and, with auto-merge off, mergeable now.
# GitHub works out mergeability only once asked: UNKNOWN is read again.
for _ in 1 2 3; do
  [ "$(jq -r .mergeable <<<"$view")" = UNKNOWN ] || break
  sleep 2
  read_view
done
# null, as for a token that may not see the setting, counts as on
auto=$("$forge" api "repos/$repo" --jq .allow_auto_merge 2>"$errors") ||
  { cat "$errors" >&2; echo "cannot read whether $repo has auto-merge on" >&2; exit 2; }
missing=()
ci=$("$here/ci-green.sh" "$pr" 2>&1)
case $? in
  0) head=${ci##*$'\n'} ;; # the commit judged: the merge takes no other
  2) echo "${ci//$'\n'/, }" >&2; exit 2 ;; # forge failed: no verdict on CI
  *) missing+=("CI: ${ci//$'\n'/, }") ;;
esac
open=$(open_threads "$pr") || exit 2
[ "$open" = 0 ] || missing+=("$open unresolved review threads")
read -r draft mergeable merge_state base < <(jq -r '"\(.isDraft) \(.mergeable) \(.mergeStateStatus) \(.baseRefName)"' <<<"$view")
conflict=0
[ "$mergeable" != CONFLICTING ] && [ "$merge_state" != DIRTY ] || conflict=1
[ $conflict = 0 ] || missing+=("it conflicts with $base: merge $base in, resolve, wait for green CI")
[ "$draft" != true ] || missing+=("it is a draft: once the user asked to ship it, run forge pr ready $pr")
held=$(hold_labels "$view") || exit 2
[ -z "$held" ] || missing+=("it is labelled $held: it does not merge until the label is removed")
# `forge pr merge --auto` merges at once only in these states, and otherwise turns auto-merge on, which the repo refuses.
if [ "$auto" = false ] && [ $conflict = 0 ] && [ "$draft" != true ]; then
  case $merge_state in
    CLEAN | HAS_HOOKS | UNSTABLE) ;;
    BEHIND) missing+=("it is behind $base and auto-merge is off in this repo, so the merge train cannot bring it level: merge $base in, wait for green CI") ;;
    BLOCKED) [ ${#missing[@]} -gt 0 ] || missing+=("a branch rule blocks it (e.g. a missing review), and with auto-merge off it cannot wait in the train") ;;
    *) missing+=("the forge has not said it can merge ($merge_state) and auto-merge is off in this repo: run the gate again") ;;
  esac
fi
if [ ${#missing[@]} -gt 0 ]; then
  msg=$(printf '%s; ' "${missing[@]}")
  echo "not-ready #$pr: ${msg%; }"
  exit 1
fi

# needs-human on the PR, an issue it closes or its spec issue: the user verifies it first.
[ -n "$flagged" ] || flagged=$(needs_human "$pr" "$view") || exit 2
if [ -n "$flagged" ]; then
  change=$(change_of) || { echo "cannot read #$pr's change" >&2; exit 2; }
  echo "verify #$pr: needs-human on $flagged; run your verify round on change $change, nothing was queued"
  exit 4
fi

# A message of its own: GitHub's default quotes the branch's commits, and a `[skip ci]` in one skips CI on the base branch.
message=$("$forge" pr squash-message "$pr" 2>"$errors") && [ -n "$message" ] ||
  { cat "$errors" >&2; echo "cannot read #$pr's commits" >&2; exit 2; }
"$forge" pr merge "$pr" --squash --auto --subject "${message%%$'\n'*}" --body-file - --match-head-commit "$head" <<<"${message#*$'\n\n'}" >/dev/null || { echo "forge pr merge $pr --squash --auto failed" >&2; exit 2; }
# A green PR can merge before the train's next poll: this marker makes the train track it, and so report the merge.
{ mkdir -p "$state" && : >"$state/queued-$pr"; } || echo "cannot tell the merge train about #$pr: its merge may go unreported" >&2
if [ "$auto" = false ]; then
  echo "queued #$pr: merged at once, as auto-merge is off in this repo; the merge train reports it"
else
  echo "queued #$pr: auto-merge on; the merge train lands it"
fi
