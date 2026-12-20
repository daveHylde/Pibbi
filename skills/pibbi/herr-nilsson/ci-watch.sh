#!/bin/bash
# ci-watch.sh: wait for a PR's checks in one background job and mail the session the result, so no model turn
# polls CI. Start it detached and end the turn; in a pane running Pibbi's nilsson-inbox extension the mail wakes
# the session:
#
#   setsid nohup <herr-nilsson skill dir>/ci-watch.sh <pr> >/dev/null 2>&1 &
#
# Without that wake (outside herdr, a subagent or headless run, another harness), start it the same way with
# HERDR_PANE_ID unset and check in with `ci-watch.sh --wait <pr> [secs]`: it blocks until the exit file exists or
# secs (default 270, under the harness's 5-minute call limit) pass, then prints the exit file and the errors and
# exits 0, or exits 3, silent, when the watch is still running.
#
# It waits up to 3 minutes for a workflow run on the PR's head (else `gh pr checks` reads the old head's checks),
# then `gh pr checks <pr> --watch --fail-fast` for up to 30 minutes, retrying gh's "no checks reported" for about a
# minute (checks register a little after their run). The exit code lands in $CI_WATCH_DIR/ci-<pr>.exit (0 is green)
# and gh's errors in ci-<pr>.err. Inside herdr ($HERDR_PANE_ID set) it claims the mailbox ci-<pane> for this pane
# with the sibling mail.sh and sends it one line: `ci #<pr>: green` or `ci #<pr>: red (exit <rc>)`, plus
# `: <last error>` when gh wrote one, which Pibbi's nilsson-inbox extension delivers as a user message.
# CI_WATCH_DIR defaults to /tmp.
set -u

usage() {
  echo "usage: ci-watch.sh <pr> | ci-watch.sh --wait <pr> [secs]" >&2
  exit 2
}

num='^[0-9]+$'
dir=${CI_WATCH_DIR:-/tmp}

if [ "${1:-}" = --wait ]; then
  [[ ${2:-} =~ $num ]] && [[ ${3:-270} =~ $num ]] && [ $# -le 3 ] || usage
  for ((i = 0; i < ${3:-270}; i += 10)); do
    [ -f "$dir/ci-$2.exit" ] && break
    sleep $((${3:-270} - i < 10 ? ${3:-270} - i : 10))
  done
  [ -f "$dir/ci-$2.exit" ] || exit 3
  cat "$dir/ci-$2.exit" "$dir/ci-$2.err" 2>/dev/null
  exit 0
fi

[ $# -eq 1 ] && [[ $1 =~ $num ]] || usage
pr=$1
mail="$(dirname "$0")/mail.sh"
exit_file=$dir/ci-$pr.exit
err=$dir/ci-$pr.err
try=$dir/ci-$pr.try
rm -f "$exit_file" "$err"

box=""
if [ -n "${HERDR_PANE_ID:-}" ]; then
  box="ci-${HERDR_PANE_ID//[^A-Za-z0-9_-]/_}"
  bash "$mail" claim "$box" 2>>"$err" || box=""
fi

rc=1
if head=$(gh pr view "$pr" --json headRefOid --jq .headRefOid 2>>"$err"); then
  for i in $(seq 18); do
    [ -n "$(gh run list --commit "$head" --limit 1 --json databaseId --jq '.[].databaseId' 2>>"$err")" ] && break
    sleep 10
  done
  for j in $(seq 7); do
    timeout 1800 gh pr checks "$pr" --watch --fail-fast --interval 30 >/dev/null 2>"$try"
    rc=$?
    grep -q 'no checks reported' "$try" && [ "$j" -lt 7 ] || break
    sleep 10
  done
  cat "$try" >>"$err"
  rm -f "$try"
fi
echo "$rc" >"$exit_file"

[ -n "$box" ] || exit 0
if [ "$rc" = 0 ]; then
  msg="ci #$pr: green"
else
  last=$(grep -v '^[[:space:]]*$' "$err" | tail -n 1)
  msg="ci #$pr: red (exit $rc)${last:+: $last}"
fi
bash "$mail" send "$box" "$msg"
