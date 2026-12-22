#!/bin/bash
# Restart one herdr pi session onto the installed Pibbi: quit pi in its pane and start it again on the same
# conversation, under the same name, in the same pane and directory, with the flags it was started with. A flag that
# picks a session (--session, --continue, --resume, --fork…) is replaced by `--session <file>`, and prompt text is
# dropped, so a start prompt never runs again. Never moves the focus.
#
#   restart.sh [--old-code] <name|pane>
#
# Refused: a session that is working or blocked, has no session file, is not in herdr, is the caller's own pane, or
# is already being restarted. Running subagents and unsent editor text are not checked.
#
# The quit is asked for in ${XDG_STATE_HOME:-~/.local/state}/pibbi/quit/<pid>.json and answered by Pibbi's
# restart-quit extension in that pi, which calls ctx.shutdown() only if it is idle with nothing queued, in the same
# synchronous step: a turn that started just before wins. A session on older code does not answer. --old-code then
# presses Ctrl+D (pi quits on it only with an empty editor) after re-reading the status; a turn that starts between
# that reading and the key press is NOT caught.
#
# While it works, pibbi/restarting/<name>.json marks the session ({name, pane, pid, sessionFile, since, expires},
# epoch ms; past `expires` it counts as absent). Success only after the agent is ready again on the same session
# file, under its name, with its inboxes claimed and a new pid. Otherwise: exit 1, what is missing, how to resume.
# PIBBI_RESTART_WAIT=<seconds> overrides each wait (quit answer 10, exit 30, start 60, checks 15).
set -uo pipefail

say() { echo "restart.sh: $*" >&2; }
die() { say "$*"; exit 1; }

old_code=0
[ "${1:-}" = --old-code ] && { old_code=1; shift; }
[ $# -eq 1 ] || { echo "usage: restart.sh [--old-code] <name|pane>" >&2; exit 2; }
target=$1

state="${XDG_STATE_HOME:-$HOME/.local/state}"
mail_root="$state/herr-nilsson/mail"
root="$state/pibbi"
mail_sh="$(dirname "${BASH_SOURCE[0]}")/mail.sh"
answer_wait=${PIBBI_RESTART_WAIT:-10}
exit_wait=${PIBBI_RESTART_WAIT:-30}
start_wait=${PIBBI_RESTART_WAIT:-60}
check_wait=${PIBBI_RESTART_WAIT:-15}

now_ms() { date +%s%3N; }
agent() { herdr agent get "$pane" 2>/dev/null | jq -c '.result.agent // empty'; }
field() { jq -r "$1 // empty" <<<"$2"; }
pane_pi() { herdr pane process-info --pane "$pane" 2>/dev/null | jq -r '[.result.process_info.foreground_processes[] | select(.name == "pi")][0].pid // empty'; }
# wait_for <seconds> <command…>: until the command succeeds.
wait_for() {
  local end=$((SECONDS + $1))
  shift
  until "$@"; do
    [ "$SECONDS" -ge "$end" ] && return 1
    sleep 0.2
  done
}
write() { # <file> <content>, atomically
  mkdir -p "$(dirname "$1")" && printf '%s\n' "$2" >"$1.$$.tmp" && mv "$1.$$.tmp" "$1"
}

agents=$(herdr agent list 2>/dev/null) || die "herdr does not answer: only a session in herdr can be restarted"
found=$(jq -c --arg t "$target" '[.result.agents[] | select(.name == $t or .pane_id == $t)][0] // empty' <<<"$agents")
[ -n "$found" ] || die "no agent '$target' in herdr (a session outside herdr cannot be restarted)"
[ "$(field .agent "$found")" = pi ] || die "'$target' is not a pi session"
pane=$(field .pane_id "$found")
name=$(field .name "$found")
cwd=$(field .cwd "$found")
label=${name:-$pane}
session=$(field 'select(.agent_session.kind == "path") | .agent_session.value' "$found")
[ "$pane" != "${HERDR_PANE_ID:-}" ] || die "$label is this command's own pane: restart it from another one"
idle() { case $(field .agent_status "$1") in idle | done) ;; *) return 1 ;; esac; }
idle "$found" || die "refused: $label is $(field .agent_status "$found")"
[ -n "$session" ] && [ -f "$session" ] || die "refused: $label has no session file, so its conversation would be lost"

pid=$(pane_pi)
[ -n "$pid" ] && [ -r "/proc/$pid/cmdline" ] || die "no pi process found in pane $pane"
mapfile -d '' -t argv <"/proc/$pid/cmdline"
# What follows pi itself, also when an interpreter runs it (`node …/cli.js`).
start=-1
for i in "${!argv[@]}"; do
  case ${argv[i]##*/} in pi | cli.js) start=$((i + 1)); break ;; esac
done
[ "$start" -ge 0 ] || die "cannot read the start flags of pid $pid: ${argv[*]}"
args=("${argv[@]:start}")

# Which arguments take the next one as their value, as pi's own parser (dist/cli/args.js) reads them.
flags=()
shown=()
for ((i = 0; i < ${#args[@]}; i++)); do
  arg=${args[i]}
  take=0
  drop=0
  next=${args[i + 1]-}
  case $arg in
    --) break ;;
    --continue | -c | --resume | -r | --no-session | --print | -p) drop=1 ;;
    --session | --session-id | --fork) drop=1; take=1 ;;
    --provider | --model | --api-key | --system-prompt | --append-system-prompt | --name | -n | --session-dir | --models | \
      --tools | -t | --exclude-tools | -xt | --thinking | --export | --extension | -e | --skill | --prompt-template | \
      --theme | --use-theme | --tui-mode | --mode) take=1 ;;
    --no-tools | --no-builtin-tools | --no-extensions | --no-mcp | --no-skills | --no-prompt-templates | --no-themes | \
      --no-context-files | --verbose | --approve | --no-approve | --offline | --*=*) ;;
    --*) [[ $next == [-@]* ]] || take=1 ;;
    -*) ;;
    *) drop=1 ;; # prompt text or @file
  esac
  [ $((i + 1)) -lt ${#args[@]} ] || take=0
  if [ "$drop" = 0 ]; then
    flags+=("$arg")
    shown+=("$arg")
    if [ "$take" = 1 ]; then
      flags+=("$next")
      [ "$arg" = --api-key ] && shown+=('***') || shown+=("$next")
    fi
  fi
  i=$((i + take))
done
resume="cd $(printf '%q' "$cwd") && pi$(printf ' %q' ${shown[@]+"${shown[@]}"} --session "$session")"

boxes=()
for file in "$mail_root"/*/pane; do
  [ -f "$file" ] && [ "$(cat "$file")" = "$pane" ] && boxes+=("$(basename "$(dirname "$file")")")
done

# herdr needs a name to start an agent; an unnamed session gets one for the start and loses it again after.
start_name=${name:-restart-$(tr -c 'a-z0-9\n' - <<<"${pane,,}")}
mark="$root/restarting/$start_name.json"
request="$root/quit/$pid.json"
answer="$root/quit/$pid.answer.json"
marked=0
cleanup() {
  [ "$marked" = 1 ] && rm -f "$mark" "$request" "$answer"
  return 0
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

if [ -f "$mark" ]; then
  [ "$(jq -r '.expires // 0' "$mark" 2>/dev/null || echo 0)" -le "$(now_ms)" ] || die "$label is already being restarted ($mark)"
  rm -f "$mark"
fi
since=$(now_ms)
expires=$((since + (answer_wait + exit_wait + 2 * start_wait + check_wait + 30) * 1000))
mkdir -p "$root/restarting"
jq -nc --arg name "$start_name" --arg pane "$pane" --argjson pid "$pid" --arg session "$session" --argjson since "$since" --argjson expires "$expires" \
  '{name: $name, pane: $pane, pid: $pid, sessionFile: $session, since: $since, expires: $expires}' >"$mark.$$.tmp" || die "cannot write $mark"
# ln fails when another restart made the mark first.
ln "$mark.$$.tmp" "$mark" 2>/dev/null || { rm -f "$mark.$$.tmp"; die "$label is already being restarted ($mark)"; }
rm -f "$mark.$$.tmp"
marked=1

echo "restarting $label (pane $pane, pid $pid)"
echo "  session: $session"
echo "  resume by hand: $resume"

id="$$-$RANDOM$RANDOM"
rm -f "$answer"
write "$request" "$(jq -nc --arg id "$id" --argjson pid "$pid" --arg session "$session" --argjson expires "$(($(now_ms) + answer_wait * 1000))" \
  '{id: $id, pid: $pid, sessionFile: $session, expires: $expires}')" || die "cannot write $request"
answered() { [ "$(jq -r '.id // empty' "$answer" 2>/dev/null)" = "$id" ]; }
if ! wait_for "$answer_wait" answered; then
  # Removing the request withdraws it. If it is already gone, the session took it and its answer is on the way.
  if rm "$request" 2>/dev/null; then
    [ "$old_code" = 1 ] || die "$label did not answer the quit request (older code?): nothing was changed. --old-code quits it by keys."
    idle "$(agent)" || die "refused: $label is no longer idle"
    herdr agent send-keys "$pane" ctrl+d >/dev/null || die "cannot send keys to $pane"
  else
    wait_for "$answer_wait" answered || die "$label took the quit request but never answered: look at pane $pane"
  fi
fi
if answered && [ "$(jq -r .ok "$answer")" != true ]; then
  die "refused: $label: $(jq -r .reason "$answer")"
fi

fail() {
  say "$1"
  say "session: $session"
  say "resume by hand: $resume"
  exit 1
}
gone() { ! kill -0 "$pid" 2>/dev/null; }
wait_for "$exit_wait" gone || fail "$label did not quit (pid $pid still runs; unsent text in its editor keeps Ctrl+D from quitting)"
shell_back() { [ -z "$(pane_pi)" ]; }
wait_for "$exit_wait" shell_back || fail "pane $pane did not return to its shell"

start_pi() { started=$(herdr agent start "$start_name" --kind pi --pane "$pane" --timeout $((start_wait * 1000)) -- ${flags[@]+"${flags[@]}"} --session "$session" 2>&1); }
start_error=""
if ! start_pi; then
  # The shell may not have shown its prompt yet. Only retry with no pi in the pane: a second start would type into it.
  sleep 1
  if [ -n "$(pane_pi)" ] || ! start_pi; then start_error=$started; fi
fi

missing=()
check() {
  local now new_pid
  missing=()
  now=$(agent)
  new_pid=$(pane_pi)
  [ -n "$new_pid" ] && [ "$new_pid" != "$pid" ] || missing+=("a new pi process in pane $pane")
  case $(field .agent_status "${now:-null}") in idle | done | working | blocked) ;; *) missing+=("a ready agent") ;; esac
  [ "$(field .agent_session.value "${now:-null}")" = "$session" ] || missing+=("the same session file")
  [ "$(field .name "${now:-null}")" = "$name" ] || missing+=("the name '$name' (herdr agent rename $pane $name)")
  [ "$(field .cwd "${now:-null}")" = "$cwd" ] || missing+=("the working directory $cwd")
  [ ${#missing[@]} -eq 0 ]
}
if [ -n "$start_error" ]; then
  check
  missing=("a ready agent ($start_error)" ${missing[@]+"${missing[@]}"})
else
  [ -n "$name" ] || herdr agent rename "$pane" --clear >/dev/null 2>&1
  wait_for "$check_wait" check
fi
for box in ${boxes[@]+"${boxes[@]}"}; do
  HERDR_PANE_ID=$pane bash "$mail_sh" claim "$box" && [ "$(cat "$mail_root/$box/pane")" = "$pane" ] || missing+=("the inbox $box (mail.sh claim $box in pane $pane)")
done
[ ${#missing[@]} -eq 0 ] || fail "$label is not back. Missing: $(printf '%s; ' "${missing[@]}")"
echo "restarted $label: same conversation, pane $pane, pid $(pane_pi)${boxes[0]:+, inbox ${boxes[*]}}"
