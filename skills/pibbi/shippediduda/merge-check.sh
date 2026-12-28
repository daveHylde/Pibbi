#!/usr/bin/env bash
# What bare /shippediduda does after green: merge here, or leave the merge to a running train.
#   merge-check.sh [--approved <change>] <pr>
# Run from the repo's checkout. One stdout line, and an exit code:
#   0 merge #N <sha> / merged #N       no train holds the merge (CI green on <sha>) / the PR already merged
#   3 train #N                         a running train, local or remote, owns the merge
#   1 held #N: ...                     a draft, closed PR, red CI, or a needs-human, on-hold or merge-later label stops it
#   2                                  bad arguments, or the forge, train service or state directory failed
# --approved <change> records the verify round's approval (the <change> id its verify line gave) in the train's
# state dir; a PR whose diff has changed since puts needs-human back instead of merging unseen work.
# A remote train configured in $state/remote-train (a URL, one line) is asked before any local lock check;
# unreachable → exit 2, never a silent merge. The status format it returns is pending #782 (train on the Gitea
# node); until then any configured URL that answers blocks the direct merge rather than silently bypassing a
# train on another machine.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/../merge-train/pr-lib.sh"

approved=""
case "${1:-}" in
  --approved) approved="${2:-}"; shift 2 ;;
esac
[ $# -eq 1 ] && [[ $1 =~ ^[0-9]+$ ]] || { echo "usage: merge-check.sh [--approved <change>] <pr>" >&2; exit 2; }
[ -z "$approved" ] || [[ $approved =~ ^[0-9a-f]{12}$ ]] || { echo "usage: merge-check.sh [--approved <change>] <pr>" >&2; exit 2; }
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

# change_of: a hash of the PR's diff without its line numbers, as ready-gate.sh computes it: new work changes it.
change_of() {
  listable "$pr" "$(jq -r '.changedFiles // 0' <<<"$view")"
  "$forge" api --paginate "repos/$repo/pulls/$pr/files?per_page=100" --jq '.[] | [.filename, .previous_filename, .status,
    (if .patch then [.patch | split("\n")[] | select(startswith("@@") | not)] else .sha end)] | tojson' | sha256sum | cut -c1-12
}

# An approval outlives this run. The PR no longer being the approved change puts needs-human back.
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

[ -n "$flagged" ] || flagged=$(needs_human "$pr" "$view") || exit 2
if [ -n "$flagged" ]; then
  change=$(change_of) || { echo "cannot read #$pr's change" >&2; exit 2; }
  echo "held #$pr: needs-human on $flagged; run your verify round on change $change, nothing was merged"
  exit 1
fi

mkdir -p "$state" || { echo "cannot read the merge-train state for $repo" >&2; exit 2; }

# A remote train, configured by URL in $state/remote-train, is asked before the local lock.
# Fail closed: unreachable or an answer that is not a clear "not running" stops the merge.
# The status format is pending #782; until a train service exists, any configured URL that does not
# answer cleanly blocks the direct merge rather than silently bypassing a train on another machine.
if [ -f "$state/remote-train" ]; then
  remote_url=$(head -1 "$state/remote-train")
  if [ -n "$remote_url" ]; then
    remote_answer=$(curl -sf --max-time 5 "$remote_url" 2>"$errors") || {
      cat "$errors" >&2
      echo "cannot reach the configured merge train at $remote_url for $repo; not merging" >&2
      exit 2
    }
    # Pending #782: the service's status format. Until then, any answer blocks the direct path.
    echo "a merge train is configured at $remote_url for $repo; its status format is pending #782, so the direct merge is refused" >&2
    echo "train #$pr"
    exit 3
  fi
fi

exec 8>"$state/lock" || { echo "cannot read the merge-train lock for $repo" >&2; exit 2; }
if ! flock -n 8; then
  echo "train #$pr"
  exit 3
fi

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
