# Sourced first by a fake gh whose fixtures have the shape of `gh pr view --json` and the like: answers the REST calls
# `forge` makes (scripts/lib/forge-rest.ts) from what the fake says to the same question in gh's words, which it so logs.
# A failure and its stderr pass through.
[ "$1" = api ] || return 0
case $2 in
  'repos/{owner}/{repo}/git/'*) return 0 ;; # asked for as it is
  'repos/{owner}/{repo}'*) at=${2#'repos/{owner}/{repo}'} at=${at%%\?*} ;;
  *) return 0 ;;
esac
pull='{number, title: (.title // "T"), body, html_url: .url, state: (if .state == "MERGED" then "closed" else (.state // "OPEN" | ascii_downcase) end),
  merged_at: (if .state == "MERGED" then "2026-12-20T10:00:00Z" else null end), draft: (.isDraft // false), labels: (.labels // []),
  head: {ref: .headRefName, sha: .headRefOid, repo: {full_name: (if .isCrossRepository then "fork/r" else "o/r" end)}},
  base: {ref: .baseRefName, repo: {full_name: "o/r"}}, changed_files: .changedFiles,
  auto_merge: (if .autoMergeRequest then {merge_method: "squash"} else null end),
  mergeable: (if .mergeable == "MERGEABLE" then true elif .mergeable == "CONFLICTING" then false else null end),
  mergeable_state: (.mergeStateStatus // "UNKNOWN" | ascii_downcase)}'
set -o pipefail
n=${at#/*/} n=${n%%/*}
# `forge pr checks` reads the PR only for its head: the fake is not asked, so that it counts and logs one question.
asked=" $(tr '\0' ' ' <"/proc/$PPID/cmdline")"
case $at in
  '') "$0" repo view --json nameWithOwner | jq '{full_name: .nameWithOwner}' ;;
  /pulls) "$0" pr list --json all | jq "map($pull)" ;;
  /pulls/*/update-branch) "$0" pr update-branch "$n" && echo '{}' ;;
  /pulls/*/commits) cat "$T/gh/commits-$n.json" 2>/dev/null || echo '[[{"commit": {"message": "feat: a thing [skip ci]\n\nWhy."}, "parents": [{}]}]]' ;;
  /pulls/*)
    if [[ $asked == *' pr checks '* ]]; then echo "{\"head\": {\"sha\": \"sha$n\", \"ref\": \"x\"}}"
    else "$0" pr view "$n" --json headRefName,mergeable --jq . | jq "$pull"; fi ;;
  /issues/*) "$0" issue view "$n" ${GH_REPO:+-R "$GH_REPO"} --json labels | jq '{labels: (.labels // []), state: "open"}' ;;
  /commits/*/check-runs)
    watch=''
    [[ $asked != *' --watch '* ]] || watch=--watch
    found=$("$0" pr checks "${n#sha}" $watch --json bucket) || exit
    [ -n "$found" ] || found='[{"bucket": "pass"}]'
    jq <<<"$found" '{pass: "success", fail: "failure", cancel: "cancelled", skipping: "skipped"} as $c
      | [{check_runs: [to_entries[] | {id: .key, name: (.value.name // "check \(.key)"), status: (if .value.bucket == "pending" then "queued" else "completed" end), conclusion: $c[.value.bucket]}]}]' ;;
  /commits/*/status) echo '[{"statuses": []}]' ;;
  *) echo "gh-rest.sh: $2 has no answer" >&2; exit 1 ;;
esac
exit
