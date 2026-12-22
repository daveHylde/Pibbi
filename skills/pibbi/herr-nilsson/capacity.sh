#!/bin/bash
# capacity.sh: does this machine have headroom for more agent work? Prints one line and a verdict, e.g.
#   heavy 1/2 busy, 0 waiting, recent wait 0s · cpu psi some avg60 12% · mem avail 35G · agents.slice 21G · sessions 1/10 · usage window 40% · verdict: go
# and exits 0 on go, 1 on hold, so `capacity.sh >/dev/null && start-more` works. A hold names its reasons:
#   … · verdict: hold (heavy line, cpu psi 72%, sessions 10/10)
#
# Hold when: heavy jobs wait in line for a slot now, or the median wait of the heavy jobs logged in the last
# 30 minutes (at most the last 10) is over CAPACITY_WAIT_MAX_S (60): gates queueing means more workers only lengthen
# the line; CPU pressure (PSI `some` avg60) is over CAPACITY_PSI_MAX (60 %); memory available is under
# CAPACITY_MEM_MIN_GB (8); the unfinished implementation sessions (local herdr agents named spec<n>-owner, one whose
# agent is done or idle only while its spec/<n>-… PR is open or #<n> is on herr-nilsson's plan) are at or over
# the session cap (below): the 5-hour token quota is shared, and the machine signals do not see it; the 5-hour
# usage window is at or over 100 minus CAPACITY_RESERVE_PCT (0) used, --ticket included: by default all of it is used,
# and a user who wants to keep a reserve sets the variable (the file is CAPACITY_USAGE, below). A signal it cannot read is left out of the line and the verdict, the usage window excepted:
# the line then says `usage window unknown`, so a dead guard shows. It never fails.
#
# A `- pause: <why>` line in herr-nilsson's standing orders file also holds ("paused"), --ticket included: the user
# stopped new work. Removing the line resumes. The file is CAPACITY_ORDERS, default
# ${PI_CODING_AGENT_DIR:-~/.pi/agent}/herr-nilsson/<owner_repo>.orders.md from the checkout's origin remote.
#
# --ticket: the caller is an implementation session about to start a ticket subagent, already counted: the sessions
# part is shown but its ceiling skipped.
#
# Where it reads (override for tests): CAPACITY_PROC (/proc: pressure/cpu, meminfo, locks), CAPACITY_HEAVY_DIR
# (/run/heavy when it exists, else ${XDG_RUNTIME_DIR}/heavy: slot.N and queue, flocked by `heavy`), CAPACITY_HEAVY_LOG
# (${XDG_STATE_HOME:-~/.local/state}/heavy/jobs.log), HEAVY_SLOTS (as heavy: 4 from 24 threads, else 2), CAPACITY_CGROUP (the user's agents.slice),
# CAPACITY_ORDERS (the orders file), CAPACITY_AGENTS (a file standing in for `herdr agent list` output), CAPACITY_PRS
# (one for `gh pr list --state open --json headRefName`; unreadable, every session counts), CAPACITY_DECISIONS
# (herr-nilsson's decisions file, default <owner_repo>.decisions.json beside the orders file), CAPACITY_NOW (epoch seconds, default now),
# CAPACITY_USAGE (${PI_CODING_AGENT_DIR:-~/.pi/agent}/usage-window.json: {"used_percentage": 0-100, "resets_at": epoch
# seconds}, the shape of a statusline `rate_limits.five_hour`; the statusline that shows the
# window writes it; with no such file, or one whose resets_at is past, the window is unknown and holds nothing).
#
# The session cap: CAPACITY_SESSIONS_MAX when set, else the decisions file's "capacity": {"sessions_max": <n>}
# (herr-nilsson writes it when the user sets a cap, so it outlives a tingfinn restart), else 10.
set -u

ticket=0
[ "${1:-}" = --ticket ] && ticket=1

uid=$(id -u)
proc=${CAPACITY_PROC:-/proc}
hdir=${CAPACITY_HEAVY_DIR:-$([ -e /run/heavy ] && echo /run/heavy || echo "${XDG_RUNTIME_DIR:-/run/user/$uid}/heavy")}
hlog=${CAPACITY_HEAVY_LOG:-${XDG_STATE_HOME:-$HOME/.local/state}/heavy/jobs.log}
slots=${HEAVY_SLOTS:-$(($(nproc) >= 24 ? 4 : 2))}
cgroup=${CAPACITY_CGROUP:-/sys/fs/cgroup/user.slice/user-$uid.slice/user@$uid.service/agents.slice}
now=${CAPACITY_NOW:-$(date +%s)}
psi_max=${CAPACITY_PSI_MAX:-60}
mem_min=${CAPACITY_MEM_MIN_GB:-8}
wait_max=${CAPACITY_WAIT_MAX_S:-60}
reserve=${CAPACITY_RESERVE_PCT:-0}
usage=${CAPACITY_USAGE:-${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/usage-window.json}

parts=()
why=()

# flocks FILE: "<held> <waiting>" flocks on FILE's inode in /proc/locks ("->" marks a waiter). cat reads
# the file a page at a time; bash's read would re-read it per line and often skip entries while other locks come and go.
flocks() {
  local ino held=0 waiting=0 line
  ino=$(stat -c %i "$1" 2>/dev/null) || { echo "0 0"; return; }
  while IFS= read -r line; do
    case "$line " in
      *" -> FLOCK "*":$ino "*) waiting=$((waiting + 1)) ;;
      *" FLOCK "*":$ino "*) held=$((held + 1)) ;;
    esac
  done <<<"$(cat "$proc/locks" 2>/dev/null)"
  echo "$held $waiting"
}

# Heavy: slots held, jobs in line (the head of the line holds the queue lock while it polls the slots, the rest wait
# on it), and the recent median wait from heavy's log.
if [ -x "$hdir" ] && [ -r "$proc/locks" ]; then
  busy=0
  for i in $(seq 1 "$slots"); do
    read -r held _ < <(flocks "$hdir/slot.$i")
    [ "$held" -gt 0 ] && busy=$((busy + 1))
  done
  read -r held waiting < <(flocks "$hdir/queue")
  line=$((held + waiting))
  h="heavy $busy/$slots busy, $line waiting"
  [ "$line" -gt 0 ] && why+=("heavy line")
  if [ -r "$hlog" ]; then
    med=$(tail -n 200 "$hlog" | while read -r d t rest; do
      s=$(date -d "$d $t" +%s 2>/dev/null) || continue
      [ "$s" -ge $((now - 1800)) ] || continue
      w=${rest#*waited=}
      [ "$w" != "$rest" ] && echo "${w%%s*}"
    done | tail -n 10 | sort -n | awk '{a[NR] = $1} END {if (NR) print a[int((NR + 1) / 2)]}')
    if [ -n "$med" ]; then
      h+=", recent wait ${med}s"
      [ "$med" -gt "$wait_max" ] && why+=("heavy waits ${med}s")
    fi
  fi
  parts+=("$h")
fi

# CPU pressure.
psi=$(awk '/^some/ {for (i = 1; i <= NF; i++) if ($i ~ /^avg60=/) {sub("avg60=", "", $i); printf "%d", $i}}' "$proc/pressure/cpu" 2>/dev/null)
if [ -n "$psi" ]; then
  parts+=("cpu psi some avg60 ${psi}%")
  [ "$psi" -gt "$psi_max" ] && why+=("cpu psi ${psi}%")
fi

# Memory.
kb=$(awk '/^MemAvailable:/ {print $2}' "$proc/meminfo" 2>/dev/null)
if [ -n "$kb" ]; then
  gb=$((kb / 1048576))
  parts+=("mem avail ${gb}G")
  [ "$gb" -lt "$mem_min" ] && why+=("mem ${gb}G")
fi
cur=$(cat "$cgroup/memory.current" 2>/dev/null)
[ -n "$cur" ] && parts+=("agents.slice $((cur / 1073741824))G")

# Implementation sessions: the dispatcher names each spec<n>-owner. One whose agent is done or idle counts only while
# its spec PR (spec/<n>-…) is open or its issue is on plan: a finished session's tab must not hold new work.
repo=$(git remote get-url origin 2>/dev/null | sed -E 's#^.*[:/]([^/:]+/[^/]+)$#\1#; s#\.git$##; s#/#_#')
board=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson/$repo
decisions=${CAPACITY_DECISIONS:-}
[ -n "$decisions" ] || { [ -n "$repo" ] && decisions=$board.decisions.json; }
sessions_max=${CAPACITY_SESSIONS_MAX:-}
[ -n "$sessions_max" ] || sessions_max=$(jq -r '.capacity.sessions_max | select(type == "number") | floor | select(. > 0)' "$decisions" 2>/dev/null)
[ -n "$sessions_max" ] || sessions_max=10
if [ -n "${CAPACITY_AGENTS:-}" ]; then
  agents=$(cat "$CAPACITY_AGENTS" 2>/dev/null)
else
  agents=$(herdr agent list 2>/dev/null)
fi
specs=$(jq -c '[.result.agents[] | {n: (.name | strings | capture("^spec(?<n>[0-9]+)-owner$").n), s: (.agent_status // "")}]' <<<"$agents" 2>/dev/null)
open='null' plan='[]'
if jq -e 'any(.[]; .s == "done" or .s == "idle")' <<<"$specs" >/dev/null 2>&1; then
  if [ -n "${CAPACITY_PRS:-}" ]; then
    open=$(cat "$CAPACITY_PRS" 2>/dev/null)
  else
    open=$(gh pr list --state open --limit 200 --json headRefName 2>/dev/null)
  fi
  open=$(jq -c '[.[].headRefName | strings | capture("^spec/(?<n>[0-9]+)-").n]' <<<"$open" 2>/dev/null) || open='null'
  [ -n "$open" ] || open='null'
  plan=$(jq -c '[.plan[]? | .item | strings | [scan("\\(#([0-9]+)")[0]] | last | strings]' "$decisions" 2>/dev/null) || plan='[]'
  [ -n "$plan" ] || plan='[]'
fi
# An unreadable PR list (open null) leaves every session counted.
k=$(jq --argjson open "$open" --argjson plan "$plan" '[.[] | select(((.s == "done" or .s == "idle") | not)
  or $open == null or (.n | IN($open[])) or (.n | IN($plan[])))] | length' <<<"$specs" 2>/dev/null)
if [ -n "$k" ]; then
  parts+=("sessions $k/$sessions_max")
  [ "$ticket" = 0 ] && [ "$k" -ge "$sessions_max" ] && why+=("sessions $k/$sessions_max")
fi

# 5-hour usage window: hold once it is used up, or used down to the reserve if one is set, tickets too.
u=$(jq -r --argjson now "$now" 'select((.resets_at // 0) > $now) | .used_percentage // empty | floor' "$usage" 2>/dev/null)
if [ -n "$u" ]; then
  parts+=("usage window ${u}%")
  [ "$u" -ge $((100 - reserve)) ] && why+=("usage window ${u}%, reserve ${reserve}%")
else
  parts+=("usage window unknown")
fi

# Standing orders: a pause line holds everything, tickets too.
orders=${CAPACITY_ORDERS:-}
[ -z "$orders" ] && [ -n "$repo" ] && orders=$board.orders.md
[ -n "$orders" ] && grep -qE '^[-*] *pause:' "$orders" 2>/dev/null && why+=("paused")

out=""
for p in "${parts[@]}"; do out+="$p · "; done
if [ ${#why[@]} -eq 0 ]; then
  echo "${out}verdict: go"
  exit 0
fi
reasons=$(printf '%s, ' "${why[@]}")
echo "${out}verdict: hold (${reasons%, })"
exit 1
