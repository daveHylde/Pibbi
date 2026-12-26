#!/usr/bin/env bash
# What bare /shippediduda does after green: merge here, or leave the merge to a running train.
#   merge-check.sh <pr>
# Run from the repo's checkout. One stdout line, and an exit code:
#   0 merge #N / merged #N             no train's lock is held / the PR already merged
#   3 train #N                         a running train holds the lock and owns the merge
#   1 held #N: ...                     a draft, closed PR, or a needs-human, on-hold or merge-later label stops it
#   2                                  bad arguments, or the forge or state directory failed
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/../merge-train/pr-lib.sh"

[ $# -eq 1 ] && [[ $1 =~ ^[0-9]+$ ]] || { echo "usage: merge-check.sh <pr>" >&2; exit 2; }
pr=$1
repo=$("$forge" repo view --json nameWithOwner -q .nameWithOwner) && [ -n "$repo" ] || { echo "not a GitHub or Gitea repo checkout" >&2; exit 2; }
key=$("$forge" repo key "$repo") && [ -n "$key" ] || { echo "cannot work out what $repo's files are named by" >&2; exit 2; }
state="${XDG_STATE_HOME:-$HOME/.local/state}/merge-train/$key"
errors=$(mktemp) || exit 2
trap 'rm -f "$errors"' EXIT
view=$("$forge" pr view "$pr" --json state,isDraft,labels,headRefName 2>"$errors") ||
  { cat "$errors" >&2; echo "cannot read #$pr" >&2; exit 2; }

case $(jq -r .state <<<"$view") in
  MERGED) echo "merged #$pr"; exit 0 ;;
  OPEN) ;;
  *) echo "held #$pr: it is closed"; exit 1 ;;
esac
[ "$(jq -r .isDraft <<<"$view")" != true ] || { echo "held #$pr: it is a draft"; exit 1; }
held=$(hold_labels "$view")
[ -z "$held" ] || { echo "held #$pr: it is labelled $held"; exit 1; }
flagged=$(needs_human "$pr" "$view") || exit 2
if [ -n "$flagged" ]; then
  echo "held #$pr: needs-human on $flagged; nothing was merged"
  exit 1
fi

mkdir -p "$state" || { echo "cannot read the merge-train state for $repo" >&2; exit 2; }
exec 8>"$state/lock" || { echo "cannot read the merge-train lock for $repo" >&2; exit 2; }
if flock -n 8; then
  echo "merge #$pr"
else
  echo "train #$pr"
  exit 3
fi
