#!/bin/bash
# capacity.sh: does this machine have headroom for more agent work? Prints one line and a verdict, e.g.
#   heavy 1/2 busy, 0 waiting, recent wait 0s · cpu psi some avg60 12% · mem avail 35G · agents.slice 21G · verdict: go
# and exits 0 on go, 1 on hold, so `capacity.sh >/dev/null && start-more` works. A hold names its reasons:
#   … · verdict: hold (heavy line, cpu psi 72%)
#
# Hold when: heavy jobs wait in line for a slot now, or the median wait of the heavy jobs logged in the last
# 30 minutes (at most the last 10) is over CAPACITY_WAIT_MAX_S (60): gates queueing means more workers only lengthen
# the line; CPU pressure (PSI `some` avg60) is over CAPACITY_PSI_MAX (60 %); memory available is under
# CAPACITY_MEM_MIN_GB (8). A signal it cannot read is left out of the line and the verdict; it never fails.
#
# Where it reads (override for tests): CAPACITY_PROC (/proc: pressure/cpu, meminfo, locks), CAPACITY_HEAVY_DIR
# (${XDG_RUNTIME_DIR}/heavy: slot.N and queue, flocked by `heavy`), CAPACITY_HEAVY_LOG
# (${XDG_STATE_HOME:-~/.local/state}/heavy/jobs.log), HEAVY_SLOTS (2), CAPACITY_CGROUP (the user's agents.slice),
# CAPACITY_NOW (epoch seconds, default now).
set -u

uid=$(id -u)
proc=${CAPACITY_PROC:-/proc}
hdir=${CAPACITY_HEAVY_DIR:-${XDG_RUNTIME_DIR:-/run/user/$uid}/heavy}
hlog=${CAPACITY_HEAVY_LOG:-${XDG_STATE_HOME:-$HOME/.local/state}/heavy/jobs.log}
slots=${HEAVY_SLOTS:-2}
cgroup=${CAPACITY_CGROUP:-/sys/fs/cgroup/user.slice/user-$uid.slice/user@$uid.service/agents.slice}
now=${CAPACITY_NOW:-$(date +%s)}
psi_max=${CAPACITY_PSI_MAX:-60}
mem_min=${CAPACITY_MEM_MIN_GB:-8}
wait_max=${CAPACITY_WAIT_MAX_S:-60}

parts=()
why=()

# flocks FILE: "<held> <waiting>" flocks on FILE's inode in /proc/locks ("->" marks a waiter).
flocks() {
  local ino held=0 waiting=0 line
  ino=$(stat -c %i "$1" 2>/dev/null) || { echo "0 0"; return; }
  while IFS= read -r line; do
    case "$line " in
      *" -> FLOCK "*":$ino "*) waiting=$((waiting + 1)) ;;
      *" FLOCK "*":$ino "*) held=$((held + 1)) ;;
    esac
  done <"$proc/locks"
  echo "$held $waiting"
}

# Heavy: slots held, jobs in line (the head of the line holds the queue lock while it polls the slots, the rest wait
# on it), and the recent median wait from heavy's log.
if [ -d "$hdir" ] && [ -r "$proc/locks" ]; then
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

out=""
for p in "${parts[@]}"; do out+="$p · "; done
if [ ${#why[@]} -eq 0 ]; then
  echo "${out}verdict: go"
  exit 0
fi
reasons=$(printf '%s, ' "${why[@]}")
echo "${out}verdict: hold (${reasons%, })"
exit 1
