#!/bin/bash
# drive-check.sh <name>: has anything a Drive pass acts on changed since the last check? Pibbi's nilsson-inbox
# extension runs it in the repo checkout after 10 idle minutes of lille-gubben's pane (<name> its mailbox, e.g.
# lille-gubben-pibbi) and wakes the model only when it says so, so a quiet org costs no model turns.
#
# It fingerprints: the open PRs (number, head, draft, overall check state: none/pending/fail/pass), the open
# ready-for-agent issues, the agents (`herdr agent list`: name and status) working in this checkout or one of its
# worktrees, lille-gubben's and herr-nilsson's own sessions aside, the worktrees' branches, capacity.sh's verdict,
# a hash of herr-nilsson's standing orders file (CAPACITY_ORDERS, else as capacity.sh derives it), and the clock hour,
# so a quiet org still wakes lille-gubben once an hour (the heartbeat: it re-reads the sessions it waits on).
# It compares that with the fingerprint saved in ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/drive/<name>.last,
# saves the new one and exits
#   0  changed (the first run too), printing one line per section that changed, e.g.
#        prs: #12 head 1a2b3c4→5d6e7f8, #14 new
#        capacity: verdict go→hold
#   1  unchanged, silent
#   2  a gh, herdr or git call failed, or capacity.sh gave no verdict: the message on stdout; nothing is saved.
#
# Test seams: DRIVE_CHECK_HOUR fixes the clock hour; gh, herdr and git come from PATH; DRIVE_CHECK_CAPACITY names the capacity script (default: herr-nilsson's capacity.sh).
set -uo pipefail

name=${1:?usage: drive-check.sh <name>}
dir="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/drive"
last=$dir/$name.last
capacity=${DRIVE_CHECK_CAPACITY:-$(dirname "$0")/../herr-nilsson/capacity.sh}

# get LABEL CMD…: CMD's stdout; on failure print "drive-check: LABEL failed: <its last error line>" and return 2.
get() {
  local label=$1 out err rc
  shift
  err=$(mktemp)
  out=$("$@" 2>"$err")
  rc=$?
  if [ $rc -ne 0 ]; then
    echo "drive-check: $label failed: $(grep -v '^[[:space:]]*$' "$err" | tail -n 1)"
    rm -f "$err"
    return 2
  fi
  rm -f "$err"
  printf '%s\n' "$out"
}

prs=$(get "gh pr list" gh pr list --state open --limit 200 --json number,headRefOid,isDraft,statusCheckRollup) || { echo "$prs"; exit 2; }
issues=$(get "gh issue list" gh issue list --label ready-for-agent --state open --limit 200 --json number) || { echo "$issues"; exit 2; }
agents=$(get "herdr agent list" herdr agent list) || { echo "$agents"; exit 2; }
trees=$(get "git worktree list" git worktree list --porcelain) || { echo "$trees"; exit 2; }
orders=${CAPACITY_ORDERS:-}
if [ -z "$orders" ]; then
  repo=$(git remote get-url origin 2>/dev/null | sed -E 's#^.*[:/]([^/:]+/[^/]+)$#\1#; s#\.git$##; s#/#_#')
  orders=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson/${repo:-none}.orders.md
fi
verdict=$(bash "$capacity" 2>/dev/null | grep -o 'verdict: [a-z][a-z]*' | tail -n 1)
[ -n "$verdict" ] || { echo "drive-check: capacity.sh gave no verdict"; exit 2; }

paths=$(awk '/^worktree / {print substr($0, 10)}' <<<"$trees" | jq -R . | jq -s .)
fp=$(
  jq -r '.[] | (.statusCheckRollup // []) as $c
    | "prs #\(.number) head=\(.headRefOid[0:7]) draft=\(.isDraft) checks=\(
        if ($c | length) == 0 then "none"
        elif any($c[]; ((.conclusion // "") + (.state // "")) | test("FAILURE|ERROR|CANCELLED|TIMED_OUT|ACTION_REQUIRED|STARTUP_FAILURE")) then "fail"
        elif any($c[]; (.status // "COMPLETED") != "COMPLETED" or .state == "PENDING" or .state == "EXPECTED") then "pending"
        else "pass" end)"' <<<"$prs" | sort -t'#' -k2n || exit 2
  jq -r '.[] | "issues #\(.number)"' <<<"$issues" | sort -t'#' -k2n || exit 2
  jq -r --argjson paths "$paths" '.result.agents[]
    | (.name // .pane_id) as $n
    | select(($n | test("^(herr-nilsson|lille-gubben)-")) | not)
    | select(.cwd as $d | any($paths[]; . as $p | $d == $p or ($d | startswith($p + "/"))))
    | "agents \($n) status=\(.agent_status)"' <<<"$agents" | sort || exit 2
  awk '/^worktree / {p = substr($0, 10)} /^branch refs\/heads\// {print "worktrees " substr($0, 19)} /^detached/ {print "worktrees detached:" p}' <<<"$trees" | sort
  echo "capacity verdict ${verdict#verdict: }"
  echo "heartbeat clock hour=${DRIVE_CHECK_HOUR:-$(date +%Y%m%d%H)}"
  echo "orders file sha=$(sha256sum "$orders" 2>/dev/null | cut -c1-12 | grep . || echo none)"
) || { echo "drive-check: could not read the gh or herdr output"; exit 2; }

mkdir -p "$dir"
if [ ! -f "$last" ]; then
  printf '%s\n' "$fp" >"$last"
  echo "first check: no saved state"
  exit 0
fi
[ "$fp" = "$(cat "$last")" ] && exit 1

# One line per section that changed: "<key> new", "<key> gone", or "<key> <field> <old>→<new>" for each field.
changes=$(printf '%s\n' "$fp" | awk -v last="$last" '
  function add(sec, item) { out[sec] = (sec in out ? out[sec] ", " : "") item }
  function rest(line) { sub(/^[^ ]+ [^ ]+ ?/, "", line); return line }
  BEGIN { while ((getline line < last) > 0) { split(line, f, " "); k = f[1] " " f[2]; old[k] = rest(line); oldk[++m] = k } }
  {
    k = $1 " " $2; r = rest($0); now[k] = 1
    if (!(k in old)) { add($1, $2 " new"); next }
    if (old[k] == r) next
    no = split(old[k], a, " "); split(r, b, " "); d = ""
    for (i = 1; i <= no; i++) if (a[i] != b[i]) {
      if (index(a[i], "=")) d = d " " substr(a[i], 1, index(a[i], "=") - 1) " " substr(a[i], index(a[i], "=") + 1) "→" substr(b[i], index(b[i], "=") + 1)
      else d = d " " a[i] "→" b[i]
    }
    add($1, $2 d)
  }
  END {
    for (i = 1; i <= m; i++) if (!(oldk[i] in now)) { split(oldk[i], f, " "); add(f[1], f[2] " gone") }
    n = split("prs issues agents worktrees capacity orders heartbeat", order, " ")
    for (i = 1; i <= n; i++) if (order[i] in out) print order[i] ": " out[order[i]]
  }')
printf '%s\n' "$fp" >"$last.tmp" && mv "$last.tmp" "$last"
echo "${changes:-state changed}"
exit 0
