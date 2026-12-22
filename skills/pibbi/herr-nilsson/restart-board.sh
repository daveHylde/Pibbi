#!/bin/bash
# Restart tingfinn onto the installed Pibbi: build it (tingfinn/build.sh), ask the running one to quit and start the
# same command again in its pane and directory.
#
#   restart-board.sh [--wait <seconds>] [<pane>]     without a pane, every pane labelled tingfinn
#
# The request is pibbi/quit/<pid>.json ({id, pid, by, expires}), answered in <pid>.answer.json: tingfinn lets the merge
# train and the dispatcher end their round (within --wait, default 300) and quits, or says why not (unsent text in its
# input field, an open dialog, a running action, a round that does not end). Exit 0: every tingfinn runs again with the
# same arguments. Else a line starting `restart-board.sh:` says why, and the exit is the worst of: 3 the build failed, or
# one quit and is not back as before; 1 one still runs and was not restarted; 2 one is too old to answer the request.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
root="${XDG_STATE_HOME:-$HOME/.local/state}/pibbi"
wait_s=300
take_wait=${PIBBI_BOARD_TAKE_WAIT:-10}
start_wait=${PIBBI_BOARD_START_WAIT:-20}
settle=${PIBBI_BOARD_SETTLE:-3}

say() { echo "restart-board.sh: $*" >&2; }
die() { say "$*"; exit 1; }

pane=""
while [ $# -gt 0 ]; do
  case $1 in
    --wait) [ $# -ge 2 ] || die "--wait needs seconds"; wait_s=$2; shift 2 ;;
    -*) die "unknown argument: $1" ;;
    *) pane=$1; shift ;;
  esac
done

mkdir -p "$root/quit" || die "cannot write $root"
exec 9>"$root/restart-board.lock"
flock -n 9 || die "another restart of tingfinn runs"

board_pid() { herdr pane process-info --pane "$1" 2>/dev/null | jq -r '[.result.process_info.foreground_processes[] | select(.name == "tingfinn")][0].pid // empty'; }

# <pane>: one tingfinn, quit and started again.
restart_one() {
  local pane=$1 pid cwd cmd request answer expires reply new end
  local argv now_argv
  pid=$(board_pid "$pane")
  [ -n "$pid" ] || { say "no tingfinn runs in pane $pane"; return 1; }
  mapfile -d '' -t argv <"/proc/$pid/cmdline"
  cwd=$(readlink "/proc/$pid/cwd") || { say "cannot read the directory of pid $pid"; return 1; }
  [ "${argv[0]}" -ef "$binary" ] || { say "pane $pane runs ${argv[0]}, not the built $binary: not restarted"; return 1; }
  cmd="cd -- $(printf '%q' "$cwd") &&$(printf ' %q' "${argv[@]}")"

  request="$root/quit/$pid.json"
  answer="$root/quit/$pid.answer.json"
  rm -f "$answer"
  expires=$(($(date +%s) + wait_s))
  jq -nc --arg id "$$.$pane" --argjson pid "$pid" --argjson by $$ --argjson expires "$((expires * 1000))" \
    '{id: $id, pid: $pid, by: $by, expires: $expires}' >"$request.tmp" && mv "$request.tmp" "$request" ||
    { say "cannot write $request"; return 1; }
  # A tingfinn that knows the request removes it. rm without -f fails when it was just taken.
  end=$((SECONDS + take_wait))
  while [ -f "$request" ] && [ "$SECONDS" -lt "$end" ]; do sleep 0.2; done
  if rm "$request" 2>/dev/null; then
    say "the tingfinn in pane $pane is too old to be asked to quit: restart it by hand"
    return 2
  fi
  end=$((expires + 10))
  until [ "$(jq -r .id "$answer" 2>/dev/null)" = "$$.$pane" ]; do
    kill -0 "$pid" 2>/dev/null || break
    [ "$(date +%s)" -lt "$end" ] || { say "the tingfinn in pane $pane did not answer"; return 1; }
    sleep 0.2
  done
  reply=$(cat "$answer" 2>/dev/null)
  rm -f "$answer"
  [ "$(jq -r .ok <<<"$reply" 2>/dev/null)" = true ] ||
    { say "not restarted: $(jq -r '.reason // "it ended without an answer"' <<<"${reply:-null}") (pane $pane)"; return 1; }

  # From here tingfinn quits: whatever fails says how to start it by hand.
  end=$((SECONDS + 30))
  while kill -0 "$pid" 2>/dev/null; do
    [ "$SECONDS" -lt "$end" ] || { say "pid $pid did not quit (pane $pane); resume by hand: $cmd"; return 3; }
    sleep 0.2
  done
  # Text already typed at the prompt would run in front of the command.
  herdr pane send-keys "$pane" ctrl+u >/dev/null 2>&1
  herdr pane run "$pane" "$cmd" >/dev/null 2>&1 || { say "herdr pane run failed in pane $pane; resume by hand: $cmd"; return 3; }
  end=$((SECONDS + start_wait))
  until new=$(board_pid "$pane") && [ -n "$new" ]; do
    [ "$SECONDS" -lt "$end" ] || { say "tingfinn did not come back in pane $pane; resume by hand: $cmd"; return 3; }
    sleep 0.2
  done
  sleep "$settle"
  [ "$(board_pid "$pane")" = "$new" ] || { say "tingfinn came back in pane $pane and ended again; resume by hand: $cmd"; return 3; }
  mapfile -d '' -t now_argv <"/proc/$new/cmdline"
  [ "$(printf '%q ' "${now_argv[@]}")" = "$(printf '%q ' "${argv[@]}")" ] ||
    { say "tingfinn runs with other arguments in pane $pane than before: ${now_argv[*]}"; return 3; }
  echo "tingfinn restarted in pane $pane (pid $pid -> $new)"
}

if [ -n "$pane" ]; then
  panes=$pane
else
  panes=$(herdr pane list 2>/dev/null | jq -r '.result.panes[] | select(.label // "" | test("(^|\\] )tingfinn$")) | .pane_id') ||
    die "herdr does not answer"
fi
[ -n "$panes" ] || { echo "no tingfinn pane"; exit 0; }
# Built before anything quits: without a binary the running one stays.
binary=$(bash "$here/../../../tingfinn/build.sh" 9>&-) || { say "the build of tingfinn failed; the running one stays"; exit 3; }

rc=0
for p in $panes; do
  restart_one "$p"
  case $? in
    3) rc=3 ;;
    1) [ "$rc" = 3 ] || rc=1 ;;
    2) [ "$rc" != 0 ] || rc=2 ;;
  esac
done
exit $rc
