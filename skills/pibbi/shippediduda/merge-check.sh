#!/usr/bin/env bash
# What bare /shippediduda does after green (land.sh asks it): merge here, or leave the merge to a running train.
#   merge-check.sh [--approved <change>] <pr>
# Run from the repo's checkout. One stdout line, and an exit code:
#   0 merge #N <sha> / merged #N       no train holds the merge (CI green on <sha>) / the PR already merged
#   3 train #N                         a running train owns the merge
#   1 held #N: ...                     a draft, closed PR, red CI, or a needs-human, on-hold or merge-later label stops it
#   2                                  bad arguments, or the forge or the state directory failed
# --approved <change> records the verify round's approval (the <change> id its verify line gave) in the train's
# state dir; a PR whose diff has changed since puts needs-human back instead of merging unseen work.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/../merge-train/pr-lib.sh"

approved=""
usage() { echo "usage: merge-check.sh [--approved <change>] <pr>" >&2; exit 2; }
if [ "${1:-}" = --approved ]; then
  [[ ${2:-} =~ ^[0-9a-f]{12}$ ]] || usage
  approved=$2
  shift 2
fi
[ $# -eq 1 ] && [[ $1 =~ ^[0-9]+$ ]] || usage
pr=$1
repo=$("$forge" repo view --json nameWithOwner -q .nameWithOwner) && [ -n "$repo" ] || { echo "not a GitHub or Gitea repo checkout" >&2; exit 2; }
key=$("$forge" repo key "$repo") && [ -n "$key" ] || { echo "cannot work out what $repo's files are named by" >&2; exit 2; }
state="${XDG_STATE_HOME:-$HOME/.local/state}/merge-train/$key"
errors=$(mktemp) || exit 2
trap 'rm -f "$errors"' EXIT
view=$("$forge" pr view "$pr" --json state,isDraft,labels,headRefName,headRefOid,changedFiles 2>"$errors") ||
  { cat "$errors" >&2; echo "cannot read #$pr" >&2; exit 2; }

case $(jq -r .state <<<"$view") in
  MERGED) echo "merged #$pr"; exit 0 ;;
  OPEN) ;;
  *) echo "held #$pr: it is closed"; exit 1 ;;
esac
[ "$(jq -r .isDraft <<<"$view")" != true ] || { echo "held #$pr: it is a draft"; exit 1; }
held=$(hold_labels "$view") || exit 2
[ -z "$held" ] || { echo "held #$pr: it is labelled $held"; exit 1; }

flagged=""
keep_approval

[ -n "$flagged" ] || flagged=$(needs_human "$pr" "$view") || exit 2
if [ -n "$flagged" ]; then
  change=$(change_of) || { echo "cannot read #$pr's change" >&2; exit 2; }
  echo "held #$pr: needs-human on $flagged; run your verify round on change $change, nothing was merged"
  exit 1
fi

mkdir -p "$state" || { echo "cannot read the merge-train state for $repo" >&2; exit 2; }

exec 8>"$state/lock" || { echo "cannot read the merge-train lock for $repo" >&2; exit 2; }
# A probe only, shared so that two checks never take each other for a train (which holds the lock exclusively), and
# let go at once: what follows is slow, and a train may start meanwhile.
if ! flock -sn 8; then
  echo "train #$pr"
  exit 3
fi
exec 8>&-

# CI must be green on the head this run would merge; ci-green.sh prints the SHA it judged.
ci=$("$here/../merge-train/ci-green.sh" "$pr" 2>&1)
case $? in
  0) sha=${ci##*$'\n'} ;;
  2) echo "${ci//$'\n'/, }" >&2; exit 2 ;; # forge failed: no verdict on CI
  *) echo "${ci//$'\n'/, }" >&2
     echo "held #$pr: CI is not green on its head; nothing was merged"
     exit 1 ;;
esac

echo "merge #$pr $sha"
