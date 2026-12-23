#!/usr/bin/env bash
# Exit 0 only when the PR's head commit has a successful CI run and the latest run of every workflow completed with
# success, skipped or neutral.
#   ci-green.sh [--look <sha>] <pr>
# --look judges <sha> without asking for the PR's head, and re-runs nothing.
# Exit 0 prints the SHA it judged, as the last line.
# Mergeable state alone is not enough: an UNSTABLE PR with cancelled runs lets `gh pr merge --auto` land it
# before its CI ran. A cancelled run is re-run (and blocks); a failed, running or missing one only blocks.
# On Gitea the run list also has the checks that are only a commit status.
# Skipped and neutral pass, as GitHub's required checks treat them: a review workflow run on workflow_run attaches
# to main's commit, and the head keeps only its skipped review_requested run. A head with only those has no CI run.
set -uo pipefail
look="" sha=""
[ "${1:-}" != --look ] || { look=1 sha=${2:-}; shift $(($# < 2 ? $# : 2)); }
[ $# -eq 1 ] && [ -n "$sha" -o -z "$look" ] || { echo "usage: ci-green.sh [--look <sha>] <pr>" >&2; exit 2; }
# By path: the merge train runs outside a session. forge is gh in a GitHub repo.
forge="$(dirname "$0")/../../../scripts/bin/forge"
# gh writes a usage hint on stderr when an agent calls `gh pr view`: its stderr is shown only when it fails.
errors=$(mktemp) || exit 2
trap 'rm -f "$errors"' EXIT
[ -n "$look" ] || sha=$("$forge" pr view "$1" --json headRefOid -q .headRefOid 2>"$errors") && [ -n "$sha" ] ||
  { cat "$errors" >&2; echo "cannot read #$1's head commit" >&2; exit 2; }
runs=$("$forge" run list --commit "$sha" --json databaseId,workflowName,status,conclusion,createdAt) || { echo "cannot list runs for $sha" >&2; exit 2; }
latest=$(jq -c 'group_by(.workflowName) | map(max_by(.createdAt))' <<<"$runs")
jq -e 'any(.[]; .conclusion == "success" or .status != "completed" or (.conclusion | IN("skipped", "neutral") | not))' \
  <<<"$latest" >/dev/null || { echo "no CI run on #$1's head $sha" >&2; exit 1; }
bad=$(jq -r '.[] | select(.status != "completed" or (.conclusion | IN("success", "skipped", "neutral") | not)) | "\(.workflowName) \(.databaseId) \(.status)/\(.conclusion // "-")"' <<<"$latest")
[ -z "$bad" ] || {
  echo "#$1's head $sha is not green: $bad" >&2
  [ -z "$look" ] || exit 1
  for id in $(jq -r '.[] | select(.conclusion == "cancelled") | .databaseId' <<<"$latest"); do "$forge" run rerun "$id" >/dev/null; done
  exit 1
}
echo "$sha"
