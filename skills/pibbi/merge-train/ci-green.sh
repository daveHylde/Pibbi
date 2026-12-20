#!/usr/bin/env bash
# Exit 0 only when the PR's head commit has CI runs and the latest run of every workflow completed with success.
#   ci-green.sh <pr>
# Mergeable state alone is not enough: an UNSTABLE PR with cancelled runs lets `gh pr merge --auto` land it
# before its CI ran. A cancelled run is re-run (and blocks); a failed, running or missing one only blocks.
set -uo pipefail
[ $# -eq 1 ] || { echo "usage: ci-green.sh <pr>" >&2; exit 2; }
sha=$(gh pr view "$1" --json headRefOid -q .headRefOid) && [ -n "$sha" ] || { echo "cannot read #$1's head commit" >&2; exit 2; }
runs=$(gh run list --commit "$sha" --json databaseId,workflowName,status,conclusion,createdAt) || { echo "cannot list runs for $sha" >&2; exit 2; }
latest=$(jq -c 'group_by(.workflowName) | map(max_by(.createdAt))' <<<"$runs")
[ "$latest" != "[]" ] || { echo "no CI run on #$1's head $sha" >&2; exit 1; }
bad=$(jq -r '.[] | select(.status != "completed" or .conclusion != "success") | "\(.workflowName) \(.databaseId) \(.status)/\(.conclusion // "-")"' <<<"$latest")
[ -z "$bad" ] || {
  echo "#$1's head $sha is not green: $bad" >&2
  for id in $(jq -r '.[] | select(.conclusion == "cancelled") | .databaseId' <<<"$latest"); do gh run rerun "$id" >/dev/null; done
  exit 1
}
