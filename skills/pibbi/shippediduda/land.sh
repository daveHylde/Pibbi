#!/usr/bin/env bash
# land.sh: wait for a ready PR's CI and review, check it and squash-merge it, in one call, so no model turn polls.
#   land.sh [--approved <change>] [--review <login>] [--read <time>] [--mine <comment url>]... <pr>
# Run it in the foreground from the PR's worktree, at the PR's head, with a long timeout on the call. It keeps no state: a call that was cut off is run
# again. One outcome line on stdout, and an exit code:
#   0 merged #N <commit>    merged now, or already
#   1 held #N: ...          something to act on: red CI, a label, a conflict, open threads (printed below the line), ...
#   2                       bad arguments, or git, the forge or a wait failed; stderr says what
#   3 train #N              a running merge train owns the merge
#   5 feedback #N: ...      reviews and comments nobody has read: printed below the line, with the --read time that
#                           says they were, and what else merge-check.sh says of the PR
# --review waits, up to 30 minutes after CI is green, for a review by that login: a bot that reviews once per PR.
# --mine names a comment the caller posted, which is no feedback. Its login does not tell: agent and user may share one.
# --approved is merge-check.sh's.
#
# A PR behind its base merges as it is when the base's new commits share no file with it and nothing conflicts,
# and the forge allows it. A PR with database migrations (a path naming them, or a .sql file), or one the forge refuses, is
# brought level first (merge, push, CI again), at most 3 times. The branch is not touched when a file is shared: that
# merge needs the verify gate.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../merge-train/pr-lib.sh
. "$here/../merge-train/pr-lib.sh"
: "${forge:?}"

usage() { echo "usage: land.sh [--approved <change>] [--review <login>] [--read <time>] [--mine <comment url>]... <pr>" >&2; exit 2; }
approved=() bot="" read_until=0 mine="[]" pr=""
while [ $# -gt 0 ]; do
  case $1 in
    --approved) [[ ${2:-} =~ ^[0-9a-f]{12}$ ]] || usage; approved=(--approved "$2"); shift ;;
    --review) [ -n "${2:-}" ] || usage; bot=$2; shift ;;
    --mine) [[ ${2:-} =~ \#(issuecomment-[0-9]+)$ ]] || usage; mine=$(jq -c --arg id "${BASH_REMATCH[1]}" '. + [$id]' <<<"$mine"); shift ;;
    --read) [[ ${2:-} =~ ^[0-9]+$ ]] || usage; read_until=$2; shift ;;
    *) [[ $1 =~ ^[0-9]+$ ]] && [ -z "$pr" ] || usage; pr=$1 ;;
  esac
  shift
done
[ -n "$pr" ] || usage

tmp=$(mktemp -d) || exit 2
trap 'rm -rf "$tmp"' EXIT
errors=$tmp/errors
die() { [ ! -s "$errors" ] || cat "$errors" >&2; echo "land: $*" >&2; exit 2; }
held() { echo "held #$pr: $*"; exit 1; }

repo=$("$forge" repo view --json nameWithOwner -q .nameWithOwner 2>"$errors") && [ -n "$repo" ] || die "not a GitHub or Gitea repo checkout"

read_view() {
  view=$("$forge" pr view "$pr" --json state,isDraft,isCrossRepository,labels,headRefName,headRefOid,baseRefName,mergeable,mergeStateStatus,reviewDecision,mergeCommit 2>"$errors") ||
    die "cannot read #$pr"
}
field() { jq -r ".$1 // \"\"" <<<"$view"; }
# done_if_merged: after a merge the forge may take a moment to show it.
done_if_merged() {
  [ "$(field state)" = MERGED ] || return 0
  echo "merged #$pr $(field mergeCommit.oid)"
  exit 0
}

# feedback: every review and comment with a text, newer than --read, as {at, who, text}.
feedback() {
  local all
  all=$("$forge" pr view "$pr" --json reviews,comments 2>"$errors") || die "cannot read #$pr's reviews and comments"
  # A time may carry a fraction or, on Gitea, an offset.
  jq -c --argjson read "$read_until" --argjson mine "$mine" '
    def epoch: capture("^(?<t>[0-9T:-]{19})[.0-9]*(?<z>Z|(?<s>[+-])(?<h>[0-9]{2}):(?<m>[0-9]{2}))$")
      | (.t + "Z" | fromdateiso8601) - (if .z == "Z" then 0 else (if .s == "-" then -1 else 1 end) * ((.h | tonumber) * 3600 + (.m | tonumber) * 60) end);
    [(.reviews[] | select(.submittedAt) | {at: (.submittedAt | epoch), who: "\(.author.login) (review, \(.state))", text: .body}),
     (.comments[] | select((.url // "" | split("#") | last) as $id | $mine | index($id) | not) | {at: (.createdAt | epoch), who: "\(.author.login) (comment)", text: .body})]
    | map(select(.at > $read and (.text // "" | test("\\S")))) | sort_by(.at)' <<<"$all" || die "cannot read the times of #$pr's feedback"
}

# wait_ci: until CI is green on $head. ci-watch.sh's own files go to a private directory, so another watch is left alone.
wait_ci() {
  local judged rc
  CI_WATCH_DIR=$tmp "$here/ci-watch.sh" "$pr" >/dev/null 2>"$errors"
  rc=$(cat "$tmp/ci-$pr.exit" 2>/dev/null) || die "the CI watch gave no result"
  judged=$(cat "$tmp/ci-$pr.head" 2>/dev/null)
  case $rc in
    0) ;;
    1) held "CI is red: $(cat "$tmp/ci-$pr.err")" ;;
    *) cp "$tmp/ci-$pr.err" "$errors"; die "no CI result (exit $rc)" ;;
  esac
  [ "$judged" = "$head" ] || held "someone pushed: its head is $judged, this checkout is at $head"
}

wait_review() {
  local n
  [ -n "$bot" ] || return 0
  for n in $(seq 90); do
    found=$("$forge" pr view "$pr" --json reviews 2>"$errors" | jq --arg bot "$bot" '[.reviews[] | select(.author.login == $bot)] | length') || found=""
    [ "${found:-0}" = 0 ] || return 0
    [ "$n" = 90 ] || sleep 20
  done
  [ -n "$found" ] || die "cannot read #$pr's reviews"
  held "no review by $bot 30 minutes after CI was green"
}

# compare: fetches the base and sets $base, $ours (the PR's files) and $shared (those the base changed too).
compare() {
  local n theirs
  for n in 1 2 3 4; do
    git fetch -q origin "$base_name" 2>"$errors" && break
    [ "$n" -lt 4 ] && grep -q 'cannot lock ref' "$errors" || die "cannot fetch $base_name"
    sleep $((n * 2))
  done
  base=$(git rev-parse FETCH_HEAD) || die "cannot read $base_name"
  ours=$(git diff --no-renames --name-only "$base...$head" 2>"$errors") && theirs=$(git diff --no-renames --name-only "$head...$base" 2>"$errors") ||
    die "cannot compare #$pr with $base_name"
  shared=$(comm -12 <(sort <<<"$ours") <(sort <<<"$theirs") | sed '/^$/d')
}

# level: merges the base in and pushes. Only for a base that shares no file with the PR.
level() {
  local tree new
  rounds=$((rounds + 1))
  [ "$rounds" -le 3 ] || held "$base_name moved during CI 3 times; bringing it level again needs a pause in other merges"
  [ "$(field isCrossRepository)" != true ] || held "it is behind $base_name and its branch is in a fork: bring it level there"
  # The checkout moves only once the push worked, so a run cut off or refused here can be repeated.
  tree=$(git merge-tree --write-tree "$head" "$base" 2>"$errors") && new=$(git commit-tree "$tree" -p "$head" -p "$base" -m "Merge $base_name into $(field headRefName)" 2>"$errors") ||
    die "cannot merge $base_name in"
  git push -q origin "$new:refs/heads/$(field headRefName)" 2>"$errors" || die "cannot push the merge of $base_name"
  git merge -q --ff-only "$new" >"$errors" 2>&1 || die "pushed the merge of $base_name, but this checkout cannot follow: git merge --ff-only $new"
  head=$new
  echo "land: level with $base_name, waiting for CI on $head" >&2
}

merge() {
  local message
  # Its own message: the default quotes the commits, and a `[skip ci]` in one skips CI on the base branch.
  message=$("$forge" pr squash-message "$pr" 2>"$errors") && [ -n "$message" ] || die "cannot read #$pr's commits"
  "$forge" pr merge "$pr" --squash --match-head-commit "$head" --subject "${message%%$'\n'*}" --body-file - \
    <<<"${message#*$'\n\n'}" >"$errors" 2>&1 && merged=1 || merged=""
  # A call that failed may still have merged it, and one that worked may take a moment to show.
  local refusal n
  refusal=$(cat "$errors")
  for n in 1 2 3 4 5; do
    read_view
    done_if_merged
    [ -n "$merged" ] || break
    sleep 3
  done
  printf '%s\n' "$refusal" >"$errors"
  [ -z "$merged" ] || die "the forge took the merge of #$pr but does not show it as merged"
}

read_view
done_if_merged
[ "$(field state)" = OPEN ] || held "it is closed"
[ "$(field isDraft)" != true ] || held "it is a draft"
labels=$(hold_labels "$view") || die "cannot read #$pr's labels"
[ -z "$labels" ] || held "it is labelled $labels"
head=$(git rev-parse HEAD) || exit 2
base_name=$(field baseRefName)
rounds=0 refused=0

while :; do
  wait_ci
  wait_review

  unread=$(feedback) || exit 2
  open=$("$forge" pr threads "$pr" 2>"$errors") || die "cannot read #$pr's review threads"
  check=$("$here/merge-check.sh" "${approved[@]}" "$pr" 2>"$errors")
  rc=$?
  if [ "$unread" != "[]" ]; then
    echo "feedback #$pr: judge it, then run again with --read $(jq 'last.at' <<<"$unread")"
    [ "$rc" = 0 ] || { echo "also: ${check:-the merge check failed}"; cat "$errors"; }
    jq -r '.[] | "\n--- \(.who)\n\(.text)"' <<<"$unread"
    [ "$(jq length <<<"$open")" = 0 ] || { echo; echo "--- unresolved threads"; jq . <<<"$open"; }
    exit 5
  fi
  case $rc in
    0) ;;
    2) die "the merge check failed" ;;
    *) echo "$check"; cat "$errors"; exit "$rc" ;;
  esac
  [[ $check == merge\ * ]] || { read_view; done_if_merged; die "the merge check says: $check"; }
  [ "${check##* }" = "$head" ] || held "someone pushed: its head is ${check##* }, this checkout is at $head"
  if [ "$(jq length <<<"$open")" != 0 ]; then
    echo "held #$pr: unresolved review threads"
    jq . <<<"$open"
    exit 1
  fi

  # GitHub works out mergeability only once asked.
  for n in $(seq 20); do
    read_view
    [ "$(field mergeStateStatus)" = UNKNOWN ] || break
    [ "$n" = 20 ] || sleep 15
  done
  done_if_merged
  [ "$(field reviewDecision)" != CHANGES_REQUESTED ] || held "a review requests changes"
  merge_state=$(field mergeStateStatus)
  case $merge_state in
    CLEAN | HAS_HOOKS | BEHIND) ;;
    DIRTY) held "it conflicts with $base_name" ;;
    BLOCKED) held "a branch rule blocks it, such as a missing approval" ;;
    *) held "the forge does not let it merge: $merge_state" ;;
  esac

  # Not by the forge's word: GitHub calls a PR BEHIND only where a rule wants it level.
  compare
  [ -z "$shared" ] || held "$base_name changed files of this PR: merge it in, pass the verify gate, push and run again: ${shared//$'\n'/, }"
  git merge-tree --write-tree "$head" "$base" >/dev/null 2>"$errors"
  case $? in
    0) ;;
    1) held "it conflicts with $base_name" ;;
    *) die "cannot try the merge with $base_name" ;;
  esac
  behind=1
  ! git merge-base --is-ancestor "$base" "$head" || behind=""
  if [ -n "$behind" ] && grep -qiE 'migration|\.sql$' <<<"$ours"; then level; continue; fi

  merge
  # Refused: because it is behind, or something changed since the look, or the forge failed. Then look again.
  [ "$(field headRefOid)" = "$head" ] || held "someone pushed: its head is $(field headRefOid), this checkout is at $head"
  refused=$((refused + 1))
  [ "$refused" -lt 4 ] || die "the forge refused the merge of #$pr"
  if [ -n "$behind" ] && grep -qiE 'up to date|out of date|outdated|behind|branch policy' "$errors"; then level; else sleep 10; fi
done
