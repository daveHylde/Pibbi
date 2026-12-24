#!/bin/bash
# ci-watch.sh: wait for a PR's checks in one background job and mail the session the result, so no model turn
# polls CI. Start it detached and end the turn; in a pane running Pibbi's nilsson-inbox extension the mail wakes
# the session:
#
#   setsid nohup <herr-nilsson skill dir>/ci-watch.sh <pr> >/dev/null 2>&1 &
#
# Without that wake (outside herdr, a subagent or headless run, another harness), start it the same way with
# HERDR_PANE_ID unset and check in with `ci-watch.sh --wait <pr> [secs]`: it blocks until there is a result or secs
# pass (default 255: with its forge calls it stays under 270 s, inside the harness's 5-minute call limit), then prints
# the exit code and the errors and exits 0, or exits 3 when there is no result for the head the PR's branch now has.
# Exit 3 is silent while the watch runs. With a result it cannot use, stderr says why: the result is for another head
# (both are named; start a watch if none is running) or the head could not be looked up (forge's error). A green result
# that names no head is never used.
#
# The result is for the PR's current head (its branch's, which forge's PR view can lag): it waits up to 3 minutes for
# the PR to show that head with a workflow run on it, then `forge pr checks <pr> --watch --fail-fast`, retrying its
# failures that print no table, such as "no checks reported" (checks register a little after their run), for about a
# minute. Green also needs, 10 s later, every check passed and every run on the head completed; a head that moved starts
# over. A cancelled check is red once no run is unfinished, unless the latest run of each workflow passed (ci-green.sh).
# A failed check ends it at once. Every other forge call is cut off after 60 s. `forge` is `gh` in a GitHub repo and
# answers in the same words for a Gitea one.
#
# The result is green (exit 0), red (1: a check failed or was cancelled) or unknown: 75 when a forge call failed (the head
# lookup, retried for about a minute; the watch, after its retries; a later look, until the time is up), 124 when the
# head's checks had not settled after 30 minutes.
#
# When it ends, forge's errors land in $CI_WATCH_DIR/ci-<pr>.err, the head the result is for in ci-<pr>.head and then
# the exit code in ci-<pr>.exit. The newest watch of a PR (ci-<pr>.pid, its PID and mailbox) owns these
# files: an older one writes none of them, and still mails its own result unless both mail the same box.
# Inside herdr ($HERDR_PANE_ID set) it claims the mailbox ci-<pane> for this pane with the sibling mail.sh and
# sends it one line: `ci #<pr>: green`, `ci #<pr>: red (exit 1)` or `ci #<pr>: unknown (exit <rc>)`, the last two plus
# `: <last error>` when there is one, which Pibbi's nilsson-inbox extension delivers as a user message.
# CI_WATCH_DIR defaults to /tmp.
set -u

usage() {
  echo "usage: ci-watch.sh <pr> | ci-watch.sh --wait <pr> [secs]" >&2
  exit 2
}

num='^[0-9]+$'
dir=${CI_WATCH_DIR:-/tmp}

# By path: this runs outside a session, where forge is not on PATH.
forge_bin="$(dirname "$0")/../../../scripts/bin/forge"
green="$(dirname "$0")/../merge-train/ci-green.sh"

# Each forge call is cut off after 60 s, or under --wait at its deadline (at least 5 s: by default two stay under 270 s).
# `forge pr checks --watch` runs under its own timeout.
wait_end=""
forge() {
  local n=60
  if [ -n "$wait_end" ]; then
    n=$((wait_end - $(now)))
    [ "$n" -gt 5 ] || n=5
  fi
  timeout "$n" "$forge_bin" "$@" && return
  n=$?
  [ "$n" != 124 ] || echo "ci-watch: forge $1 $2 timed out" >&2
  return "$n"
}

# The PR's head as pushed (tip: its branch) and as forge shows it (seen), which its checks are read from and which lags
# a push. gh writes a usage hint on stderr when an agent calls `gh pr view`: a failure leaves the error in $try.
heads() {
  local view branch
  view=$(forge pr view "$pr" --json headRefOid,headRefName,state,isCrossRepository \
    --jq 'if .state == "OPEN" and (.isCrossRepository | not) then "\(.headRefOid) \(.headRefName)" else .headRefOid end' \
    2>"$try") || return 1
  read -r seen branch <<<"$view"
  tip=$seen
  [ -z "$branch" ] || tip=$(forge api "repos/{owner}/{repo}/git/ref/heads/$branch" --jq .object.sha 2>"$try")
}
# heads, retried 10 s apart for about a minute.
lookup() {
  local k
  for k in $(seq 7); do
    heads && return
    [ "$k" = 7 ] || sleep 10
  done
  cat "$try" >>"$err"
  return 1
}
current() { [ "$tip" = "$head" ] && [ "$seen" = "$head" ]; }
now() { date +%s; }

if [ "${1:-}" = --wait ]; then
  [[ ${2:-} =~ $num ]] && [[ ${3:-270} =~ $num ]] && [ $# -le 3 ] || usage
  pr=$2 why=""
  try=$(mktemp "$dir/ci-$pr.XXXXXX") || exit 2
  trap 'rm -f "$try"' EXIT
  # A result for an older head is a leftover: the watch for the one just pushed has yet to replace it. Without a head
  # only one that is not green counts. The files are read after the lookup, which gives a watch just started time to clear them;
  # it clears the exit file first, so that one still there means the head read is its own.
  finished() {
    local head
    why=""
    [ -f "$dir/ci-$pr.exit" ] || return 1
    heads || { why=$(cat "$try"); why=${why:-ci-watch: the head lookup failed}; }
    rc=$(cat "$dir/ci-$pr.exit" 2>/dev/null) && [ -n "$rc" ] || { why=""; return 1; }
    head=$(cat "$dir/ci-$pr.head" 2>/dev/null)
    [ -f "$dir/ci-$pr.exit" ] || { why=""; return 1; }
    if [ -z "$head" ]; then
      [ "$rc" = 0 ] || return 0
      why="ci-watch: the green result names no head; start a new watch if none is running"
    elif [ -z "$why" ]; then
      [ "$head" != "$tip" ] || return 0
      why="ci-watch: the result is for head $head but the branch is at $tip; start a new watch if none is running"
    fi
    return 1
  }
  wait_end=$(($(now) + ${3:-255}))
  while :; do
    finished && break
    left=$((wait_end - $(now)))
    [ "$left" -gt 0 ] || { [ -z "$why" ] || echo "$why" >&2; exit 3; }
    sleep $((left < 10 ? left : 10))
  done
  echo "$rc"
  cat "$dir/ci-$pr.err" 2>/dev/null
  exit 0
fi

[ $# -eq 1 ] && [[ $1 =~ $num ]] || usage
pr=$1
mail="$(dirname "$0")/mail.sh"
exit_file=$dir/ci-$pr.exit
# Before anything of an older result is touched: a full disk must not cost it.
err=$(mktemp "$dir/ci-$pr.XXXXXX") && try=$(mktemp "$dir/ci-$pr.XXXXXX") || exit 2
trap 'rm -f "$err" "$try"' EXIT

box=""
if [ -n "${HERDR_PANE_ID:-}" ]; then
  box="ci-${HERDR_PANE_ID//[^A-Za-z0-9_-]/_}"
  bash "$mail" claim "$box" 2>>"$err" || box=""
fi

# The newest watch of a PR owns its result files; an older one leaves them alone.
owner=$dir/ci-$pr.pid
echo "$$ $box" >"$owner" || exit 2
rm -f "$exit_file" "$dir/ci-$pr.err" "$dir/ci-$pr.head"

# blame: the failed and cancelled checks in forge's table on stdin; forge names them nowhere else.
blame() { awk -F '\t' '$2 == "fail" || $2 == "cancel" {printf "%s%s: %s", sep, ($2 == "fail" ? "failed" : "cancelled"), $1; sep = ", "}'; }
# only_cancelled: exit 0 when that table has cancelled checks and no failed one. forge is red on them at once on Gitea, and
# not at all on GitHub, but a later run may have replaced them.
only_cancelled() { awk -F '\t' '$2 == "fail" {f = 1} $2 == "cancel" {c = 1} END {exit !(c && !f)}'; }

# Each head gets 30 minutes of rounds: waiting for it to show up, or a look at checks still unfinished. It ends unknown
# if the current head's checks neither settle nor fail: 75 if a failed call (failed) kept the last round from it, else 124.
late="ci-watch: the checks on the PR's current head had not settled after 30 minutes"
watch() {
  local deadline left running looked cancelled failed why=$late j waited
  rc=124
  lookup || return 75
  while :; do
    [ "$tip" = "$head" ] || { head=$tip waited=0 deadline=$(($(now) + 1800)); }
    [ "$(now)" -lt "$deadline" ] || break
    unset failed
    # Up to 3 minutes for the PR to show the head and a run to register on it, else forge reads an older head's checks.
    if [ "$waited" -lt 18 ] &&
      ! { current && [ -n "$(forge run list --commit "$head" --limit 1 --json databaseId --jq '.[].databaseId' 2>>"$err")" ]; }; then
      waited=$((waited + 1))
      sleep 10
      lookup || return 75
      continue
    fi
    for j in $(seq 7); do
      left=$((deadline - $(now)))
      [ "$left" -gt 0 ] || { rc=124 why=$late; break 2; }
      looked=$(timeout "$left" "$forge_bin" pr checks "$pr" --watch --fail-fast --interval 30 2>"$try")
      rc=$?
      # Without a table on stdout, a failure is the call's, not a check's.
      [ "$rc" != 0 ] && [ "$rc" != 124 ] && [ -z "$looked" ] && [ "$j" -lt 7 ] || break
      failed=$(cat "$try")
      sleep 10
    done
    unset failed
    why=$(cat "$try")
    if [ "$rc" = 124 ]; then
      why=$late
    elif [ "$rc" != 0 ] && [ -z "$looked" ]; then
      rc=75
    elif [ "$rc" = 1 ]; then
      # Cancelled checks only may have been replaced since: the second look below judges them.
      if only_cancelled <<<"$looked"; then rc=0; else why=$(blame <<<"$looked"); fi
    fi
    lookup || return 75
    if current; then
      [ "$rc" = 0 ] || break
      # Checks and runs that register after the first ones passed show up here.
      sleep 10
      looked=$(forge pr checks "$pr" 2>"$try")
      rc=$?
      why=""
      # Failed or cut off: round again.
      if [ "$rc" = 124 ] || { [ "$rc" != 0 ] && [ -z "$looked" ]; }; then
        failed=$(cat "$try") rc=124
      elif [ "$rc" = 1 ]; then
        if only_cancelled <<<"$looked"; then rc=0; else why=$(blame <<<"$looked"); fi
      fi
      cancelled=$(awk -F '\t' '$2 == "cancel" {printf "%s%s", sep, $1; sep = ", "}' <<<"$looked")
      running=$(forge run list --commit "$head" --limit 100 --json status --jq '[.[] | select(.status != "completed")] | length' 2>"$try") ||
        failed=$(cat "$try")
      # gh passes a cancelled check, but it proved nothing, unless a later run of its workflow replaced it.
      if [ "$rc" = 0 ] && [ -n "$cancelled" ] && [ "$running" = 0 ]; then
        timeout 60 "$green" --look "$head" "$pr" >/dev/null 2>"$try"
        case $? in
          0) ;;
          1) rc=1 why="cancelled: $cancelled" ;;
          # Killed: it says nothing.
          124) failed="ci-watch: ci-green.sh --look timed out" running="" ;;
          # forge's error comes first, ci-green's own line last.
          *) failed=$(grep -m 1 '[^[:space:]]' "$try") running="" ;;
        esac
      fi
      lookup || return 75
      if current; then
        # 8: still pending; 124: the look timed out or failed.
        [ "$rc" = 0 ] || [ "$rc" = 8 ] || [ "$rc" = 124 ] || break
        [ "$rc" = 0 ] && [ "$running" = 0 ] && break
      fi
    fi
    rc=124 why=$late
    sleep 10
  done
  [ -z "$why" ] || printf '%s\n' "$why" >>"$err"
  # After $why, so the mail has forge's error.
  if [ "$rc" = 124 ] && [ -n "${failed+x}" ]; then
    rc=75
    printf '%s\n' "$failed" >>"$err"
  fi
  return "$rc"
}

head=""
watch
rc=$?
if [ "$rc" = 0 ]; then
  msg="ci #$pr: green"
else
  last=$(grep -v '^[[:space:]]*$' "$err" | tail -n 1)
  verdict=unknown
  [ "$rc" != 1 ] || verdict=red
  msg="ci #$pr: $verdict (exit $rc)${last:+: $last}"
fi

# Each file lands whole, the exit file last.
publish() { echo "$1" >"$try" && mv "$try" "$2"; }
read -r pid other <"$owner"
if [ "$pid" = $$ ]; then
  mv "$err" "$dir/ci-$pr.err"
  [ -z "$head" ] || publish "$head" "$dir/ci-$pr.head"
  publish "$rc" "$exit_file"
elif [ "$other" = "$box" ]; then
  # The newer watch mails this box itself.
  exit 0
fi
[ -z "$box" ] || bash "$mail" send "$box" "$msg"
