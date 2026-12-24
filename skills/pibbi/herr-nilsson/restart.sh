#!/bin/bash
# Restart one herdr pi session onto the installed Pibbi: quit pi in its pane and start it again on the same
# conversation, under the same name, in the same pane and directory, with the flags it was started with. A flag that
# picks a session (--session, --continue, --resume, --fork…) is replaced by `--session <file>`, and prompt text is
# dropped, so a start prompt never runs again. Never moves the focus.
#
#   restart.sh [--old-code] [--unfocused] <name|pane>
#   restart.sh --drain [--wait <seconds>] [--turn <file>] [--with-caller] <name|pane>    wait until a busy session can be restarted
#                                                        (default 3600), and with --turn also until <file> is ours
#   restart.sh [--unfocused] --retry <name>              start a session again that quit and did not come back
#   restart.sh --drain-off <name|pane>                   call a drain off
#
# Refused: a session that is working or blocked, has no session file, is not in herdr, is the caller's own pane, is
# already being restarted or, from the session itself, anything a restart would lose (running subagents, unsent editor
# text, …; extensions/session-state.ts). --unfocused also refuses a focused pane, read right before the quit or the start.
#
# The new pi has to be on the same session file, by its own word. Until then the session's inboxes hold their mail
# (`restarting <pane>` in the box's pane file), and if another conversation came up they go on holding it.
#
# --drain writes pibbi/drain/<name>.json ({name, pid, sessionFile, since, expires, carryOn}): the session then starts
# no new subagents (extensions/drain.ts). It is restarted once it publishes that it is safe; an open question or wizard
# is waited for, never answered. After the restart it carries on by itself if it was busy. The mark is refreshed while
# this command waits, so a crashed command's drain expires; on the wait limit, --drain-off or an interrupt the drain is
# called off.
#
# The quit is asked for in ${XDG_STATE_HOME:-~/.local/state}/pibbi/quit/<pid>.json and answered by Pibbi's
# restart-quit extension in that pi, which calls ctx.shutdown() only if it is idle with nothing queued, in the same
# synchronous step, with every reason it has: a turn that started just before wins. A session on older code does not answer. --old-code then
# presses Ctrl+D (pi quits on it only with an empty editor) after re-reading the status; a turn that starts between
# that reading and the key press is NOT caught.
#
# While it works, pibbi/restarting/<name>.json marks the session ({name, pane, pid, sessionFile, since, expires},
# epoch ms; past `expires` it counts as absent). Success only after the agent is ready again on the same session
# file, under its name, with its inboxes claimed, a new pid, and on the installed version (loaded == installed in
# pibbi/sessions/<pid>.json; an installed Pibbi too old to publish that is only mentioned). Otherwise: what is
# missing, how to resume, and exit 4: pi was asked to quit and is not back. Exit 1: nothing was quit.
#
# --turn: of the drained sessions sharing <file>, one at a time is quit. It is created with the pane's id right before
# the quit and stays after it, also on success: the caller removes it to let the next one go. --with-caller: once
# the caller is gone, a drain that has not quit its session yet is called off.
#
# From just before the quit until the session is back, pibbi/failed/<name>.json keeps what --retry needs to start it, so
# it is there after exit 4 and after a crash of this command: not with an --api-key flag, which is not written to disk.
# A pi that opens the conversation removes it (extensions/session-state.ts), so one resumed by hand is not started again.
# --retry refuses a pane that is not at a shell prompt in the session's directory, and a conversation open elsewhere.
# PIBBI_RESTART_WAIT=<seconds> overrides each wait (quit answer 10, exit 30, start 60, checks 15).
set -uo pipefail

say() { echo "restart.sh: $*" >&2; }
die() { say "$*"; exit 1; }

usage() { echo "usage: restart.sh [--unfocused] [--old-code | --drain [--wait <seconds>] [--turn <file>] [--with-caller] | --drain-off | --retry] <name|pane>" >&2; exit 2; }
old_code=0
drain=0
drain_off=0
unfocused=0
retry=0
with_caller=0
turn=""
drain_wait=3600
while [[ ${1:-} == --* ]]; do
  case $1 in
    --old-code) old_code=1 ;;
    --drain) drain=1 ;;
    --drain-off) drain_off=1 ;;
    --unfocused) unfocused=1 ;;
    --retry) retry=1 ;;
    --with-caller) with_caller=1 ;;
    --turn) [ -n "${2:-}" ] || usage; turn=$2; shift ;;
    --wait) [[ ${2:-} =~ ^[0-9]+$ ]] || usage; drain_wait=$2; shift ;;
    *) usage ;;
  esac
  shift
done
[ $# -eq 1 ] && [ $((old_code + drain + drain_off + retry)) -le 1 ] || usage
target=$1

state="${XDG_STATE_HOME:-$HOME/.local/state}"
mail_root="$state/herr-nilsson/mail"
root="$state/pibbi"
mail_sh="$(dirname "${BASH_SOURCE[0]}")/mail.sh"
answer_wait=${PIBBI_RESTART_WAIT:-10}
exit_wait=${PIBBI_RESTART_WAIT:-30}
start_wait=${PIBBI_RESTART_WAIT:-60}
check_wait=${PIBBI_RESTART_WAIT:-15}

# shellcheck source=agent-checks.sh
source "$(dirname "${BASH_SOURCE[0]}")/agent-checks.sh"
pane_pi() { herdr pane process-info --pane "$pane" 2>/dev/null | jq -r '[.result.process_info.foreground_processes[] | select(.name == "pi")][0].pid // empty'; }
herdr_name() { # <agent json>: the name it has, or the one an unnamed session's marks and start use
  local name pane
  name=$(field .name "$1")
  pane=$(field .pane_id "$1")
  echo "${name:-restart-$(tr -c 'a-z0-9\n' - <<<"${pane,,}")}"
}
write() { # <file> <content>, atomically
  mkdir -p "$(dirname "$1")" && printf '%s\n' "$2" >"$1.$$.tmp" && mv "$1.$$.tmp" "$1"
}

if [ "$drain_off" = 1 ]; then
  off="$root/drain/$target.json"
  if [ ! -f "$off" ]; then
    found=$(herdr agent list 2>/dev/null | jq -c --arg t "$target" '[.result.agents[] | select(.name == $t or .pane_id == $t)][0] // empty')
    [ -z "$found" ] || off="$root/drain/$(herdr_name "$found").json"
  fi
  [ -f "$off" ] || die "no drain to call off for '$target'"
  rm -f "$off" || die "cannot remove $off"
  echo "drain of $target called off"
  exit 0
fi

args=()
if [ "$retry" = 1 ]; then
  saved=$(jq -ce . "$root/failed/$target.json" 2>/dev/null) || die "nothing to retry for '$target'"
  found=$saved
  pane=$(field .pane_id "$saved")
  name=$(field .name "$saved")
  cwd=$(field .cwd "$saved")
  session=$(field .session "$saved")
  pid=$(field .pid "$saved")
  label=${name:-$pane}
  mapfile -d '' -t args < <(jq -j '.flags[] + "\u0000"' <<<"$saved")
  [ -f "$session" ] || die "refused: $label has no session file any more"
  for file in "$root"/sessions/*.json; do
    other=$(jq -r --arg s "$session" 'select(.sessionFile == $s) | "\(.pid) \(.started)"' "$file" 2>/dev/null)
    [ -z "$other" ] || [ "$(sed 's/.*) //' "/proc/${other% *}/stat" 2>/dev/null | cut -d' ' -f20)" != "${other#* }" ] ||
      die "refused: the conversation of $label is open in pid ${other% *}"
  done
  front=$(herdr pane process-info --pane "$pane" 2>/dev/null) || die "refused: pane $pane is closed"
  jq -e 'all(.result.process_info.foreground_processes[]; .name | test("^-?(ba|z|fi|da)?sh$"))' <<<"$front" >/dev/null ||
    die "refused: something else runs in pane $pane"
  front=$(herdr pane get "$pane" 2>/dev/null)
  [ "$unfocused" = 0 ] || jq -e '.result.pane.focused == false' <<<"$front" >/dev/null || die "refused: pane $pane is focused"
  front=$(jq -r '.result.pane.foreground_cwd // empty' <<<"$front")
  [ "${front:-$cwd}" = "$cwd" ] || die "refused: pane $pane is in $front, not $cwd"
else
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
  [ "$drain" = 1 ] || idle "$found" || die "refused: $label is $(field .agent_status "$found")"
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
fi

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
  # "restarting <pane>" is left by a restart of this pane that did not come back.
  [ -f "$file" ] && [[ $(cat "$file") == "$pane" || $(cat "$file") == "restarting $pane" ]] && boxes+=("$(basename "$(dirname "$file")")")
done

# herdr needs a name to start an agent; an unnamed session gets one for the start and loses it again after.
start_name=$(herdr_name "$found")
mark="$root/restarting/$start_name.json"
request="$root/quit/$pid.json"
answer="$root/quit/$pid.answer.json"
drain_mark="$root/drain/$start_name.json"
gone() { [ "$retry" = 1 ] || ! kill -0 "$pid" 2>/dev/null; } # a saved pid may be another process by now
since=""
marked=0
turned=0
kept=0
asked=0
quitting=0
retries=0
failed_file="$root/failed/$start_name.json"
drain_since=""
# Whether the mark is this command's drain. A read may meet a write half done, so one that does not parse is tried again.
# `return $?`, not bare: from the EXIT trap, bash up to 5.2 gives a bare return the status from before the trap.
ours() {
  local since try
  for try in 1 2 3; do
    since=$(jq -r '.since // 0' "$drain_mark" 2>/dev/null) && [ -n "$since" ] && { [ "$since" = "$drain_since" ]; return $?; }
    [ -f "$drain_mark" ] || return 1
    sleep 0.05
  done
  return 1
}
unmark() {
  [ "$marked" = 1 ] && rm -f "$mark" "$request" "$answer"
  marked=0
}
# This command quit nothing and its request is withdrawn: never asked, still untaken, or refused.
not_quit() {
  [ "$retry" = 0 ] && [ "$quitting" = 0 ] &&
    { [ "$asked" = 0 ] || rm "$request" 2>/dev/null || [ "$(jq -r .ok "$answer" 2>/dev/null)" = false ]; }
}
cleanup() {
  if not_quit; then
    [ "$kept" = 0 ] || rm -f "$failed_file"
    [ "$turned" = 0 ] || rm -f "$turn"
  fi
  unmark
  # A drain ends here only while the old pi still runs: after a quit, the new process takes the mark and carries on.
  [ -n "$drain_since" ] && ! gone && ours && rm -f "$drain_mark"
  return 0
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

restart_budget=$((2 * (answer_wait + exit_wait + start_wait + check_wait) + 30)) # each wait can run twice

# <exclusive|refresh> <expires>: this command's drain mark. A refresh keeps what the session wrote in it.
drain_write() {
  mkdir -p "$root/drain" || return 1
  if [ "$1" = refresh ]; then
    # In place and never created, so a mark called off meanwhile stays gone. One write and no truncation, so it is never
    # empty, but a write in place is not atomic for readers: one may read it half-written (`ours` reads again). The new
    # content is at most one character shorter, so only the old final newline is left.
    local next
    next=$(jq -c --argjson expires "$2" '.expires = $expires' "$drain_mark") && [ -n "$next" ] || return 1
    printf '%s\n' "$next" | dd of="$drain_mark" bs=64k conv=nocreat,notrunc status=none 2>/dev/null
  else
    jq -nc --arg name "$start_name" --argjson pid "$pid" --arg session "$session" --argjson since "$drain_since" --argjson expires "$2" \
      '{name: $name, pid: $pid, sessionFile: $session, since: $since, expires: $expires, carryOn: false}' >"$drain_mark.$$.tmp" &&
      ln "$drain_mark.$$.tmp" "$drain_mark" 2>/dev/null
    local made=$?
    rm -f "$drain_mark.$$.tmp"
    return "$made"
  fi
}
refresh_drain() { # <expires>
  drain_write refresh "$1" && return 0
  [ -f "$drain_mark" ] || die "the drain of $label was called off"
  die "cannot write $drain_mark"
}
published="$root/sessions/$pid.json"
in_time() { [ "$SECONDS" -lt "$drain_end" ] || die "$label was not safe within ${drain_wait}s ($1): the drain is called off"; }
# Until the session publishes that it is safe and herdr shows it at rest. The mark expires 30 s after the last refresh.
wait_safe() {
  local why="" now_why opened
  while :; do
    [ -f "$drain_mark" ] && ours || die "the drain of $label was called off"
    # The user quit it: nothing to carry on in a pi started later.
    gone && { rm -f "$drain_mark"; die "$label is gone (pid $pid)"; }
    [ "$with_caller" = 0 ] || kill -0 "$PPID" 2>/dev/null || die "the caller is gone: the drain of $label is called off"
    # After a handoff or /new every quit request would be refused.
    opened=$(jq -r '.sessionFile // empty' "$published" 2>/dev/null)
    [ "${opened:-$session}" = "$session" ] || die "refused: $label went on to another conversation"
    refresh_drain $(($(now_ms) + 30000))
    [ "$(jq -r .safe "$published" 2>/dev/null)" = true ] && idle "$(agent)" && return 0
    now_why=$(jq -r '.reasons | join("; ")' "$published" 2>/dev/null)
    in_time "$now_why"
    [ "$now_why" = "$why" ] || { why=$now_why; echo "waiting for $label: ${why:-herdr does not show it idle}"; }
    sleep 1
  done
}
if [ "$drain" = 1 ]; then
  [ -f "$published" ] || die "$label publishes no state (older code?): it cannot be drained"
  if [ -f "$drain_mark" ]; then
    [ "$(jq -r '.expires // 0' "$drain_mark" 2>/dev/null || echo 0)" -le "$(now_ms)" ] || die "$label is already being drained ($drain_mark)"
    rm -f "$drain_mark"
  fi
  drain_since=$(now_ms)
  drain_write exclusive $((drain_since + 30000)) || { drain_since=""; die "cannot write $drain_mark"; }
  drain_end=$((SECONDS + drain_wait))
  echo "draining $label: it starts no new subagents (call off with: restart.sh --drain-off $start_name)"
fi

mark_session() {
  if [ -f "$mark" ]; then
    [ "$(jq -r '.expires // 0' "$mark" 2>/dev/null || echo 0)" -le "$(now_ms)" ] || die "$label is already being restarted ($mark)"
    rm -f "$mark"
  fi
  since=$(now_ms)
  expires=$((since + restart_budget * 1000))
  mkdir -p "$root/restarting"
  jq -nc --arg name "$start_name" --arg pane "$pane" --argjson pid "$pid" --arg session "$session" --argjson since "$since" --argjson expires "$expires" \
    '{name: $name, pane: $pane, pid: $pid, sessionFile: $session, since: $since, expires: $expires}' >"$mark.$$.tmp" || die "cannot write $mark"
  # ln fails when another restart made the mark first.
  ln "$mark.$$.tmp" "$mark" 2>/dev/null || { rm -f "$mark.$$.tmp"; die "$label is already being restarted ($mark)"; }
  rm -f "$mark.$$.tmp"
  marked=1
}
fail() {
  say "$1"
  say "session: $session"
  say "resume by hand: $resume"
  keep
  exit 4
}
keep() { # what --retry needs
  if [[ " ${flags[*]-} " != *" --api-key"* ]]; then
    # Its drain mark expires long before the next try, so what that has to carry on is kept here.
    [ "$drain" = 0 ] || carry_on=$(jq -r '.carryOn // false' "$drain_mark" 2>/dev/null || echo false)
    write "$failed_file" "$(jq -nc --arg name "$name" --arg pane "$pane" --arg cwd "$cwd" --arg session "$session" --argjson pid "$pid" --argjson carryOn "${carry_on:-false}" --argjson retries "$retries" \
      '{name: $name, pane_id: $pane, cwd: $cwd, session: $session, pid: $pid, carryOn: $carryOn, retries: $retries, flags: $ARGS.positional}' --args -- ${flags[@]+"${flags[@]}"})" && kept=1
  fi
}

while [ "$retry" = 0 ]; do
  [ "$drain" = 0 ] || wait_safe
  if [ -n "$turn" ] && [ "$turned" = 0 ]; then
    (set -C; echo "$pane" >"$turn") 2>/dev/null || { in_time "another session has the turn"; sleep 0.5; continue; }
    turned=1
  fi
  mark_session
  # The mark has to outlive the restart; the session adds carryOn to it when it is asked to quit.
  [ "$drain" = 0 ] || refresh_drain "$expires"

  echo "restarting $label (pane $pane, pid $pid)"
  echo "  session: $session"
  echo "  resume by hand: $resume"

  [ "$unfocused" = 0 ] || agent | jq -e '.focused == false' >/dev/null || die "refused: $label is focused"
  id="$$-$RANDOM$RANDOM"
  rm -f "$answer"
  keep
  asked=1
  write "$request" "$(jq -nc --arg id "$id" --argjson pid "$pid" --arg session "$session" --argjson expires "$(($(now_ms) + answer_wait * 1000))" \
    '{id: $id, pid: $pid, sessionFile: $session, expires: $expires}')" || { asked=0; die "cannot write $request"; }
  answered() { [ "$(jq -r '.id // empty' "$answer" 2>/dev/null)" = "$id" ]; }
  if ! wait_for "$answer_wait" answered; then
    # Removing the request withdraws it. If it is already gone, the session took it and its answer is on the way.
    if rm "$request" 2>/dev/null; then
      rm -f "$failed_file"
      kept=0
      asked=0
      [ "$old_code" = 1 ] || die "$label did not answer the quit request (older code?): nothing was changed. --old-code quits it by keys."
      idle "$(agent)" || die "refused: $label is no longer idle"
      herdr agent send-keys "$pane" ctrl+d >/dev/null || die "cannot send keys to $pane"
      quitting=1
      keep
    else
      quitting=1
      wait_for "$answer_wait" answered || fail "$label took the quit request but never answered: look at pane $pane"
    fi
  fi
  if answered && [ "$(jq -r .ok "$answer")" != true ]; then
    [ "$drain" = 1 ] || die "refused: $label: $(jq -r .reason "$answer")"
    refusal=$(jq -r .reason "$answer")
    echo "waiting for $label: $refusal"
    [ "$kept" = 0 ] || rm -f "$failed_file"
    kept=0
    asked=0
    unmark
    [ "$turned" = 0 ] || rm -f "$turn"
    turned=0
    in_time "$refusal"
    sleep 1
    continue
  fi
  quitting=1
  break
done
if [ "$retry" = 1 ]; then
  mark_session
  retries=$(jq '(.retries // 0) + 1' <<<"$saved")
  carry_on=$(jq -r '.carryOn // false' <<<"$saved")
  if [ "$carry_on" = true ]; then
    mkdir -p "$root/drain"
    write "$drain_mark" "$(jq -nc --arg name "$start_name" --argjson pid "$pid" --arg session "$session" --argjson since "$since" --argjson expires "$expires" \
      '{name: $name, pid: $pid, sessionFile: $session, since: $since, expires: $expires, carryOn: true}')" || die "cannot write $drain_mark"
  fi
fi

wait_for "$exit_wait" gone || fail "$label did not quit (pid $pid still runs; unsent text in its editor keeps Ctrl+D from quitting)"
shell_back() { [ -z "$(pane_pi)" ]; }
wait_for "$exit_wait" shell_back || fail "pane $pane did not return to its shell"

start_pi() { started=$(herdr agent start "$start_name" --kind pi --pane "$pane" --timeout $((start_wait * 1000)) -- ${flags[@]+"${flags[@]}"} --session "$session" 2>&1); }
# Until the new pi has proved to be on the same conversation, mail waits: another one in this pane must not read it.
for box in ${boxes[@]+"${boxes[@]}"}; do
  printf 'restarting %s\n' "$pane" >"$mail_root/$box/pane"
done
# Text already typed at the prompt would run in front of the start command, and herdr would still report success.
herdr pane send-keys "$pane" ctrl+u >/dev/null 2>&1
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
  agent_ready "$now" "idle done working blocked" || missing+=("a ready agent")
  [ "$(field .agent_session.value "${now:-null}")" = "$session" ] || missing+=("the same session file")
  has_name "$now" "$name" || missing+=("the name '$name' (herdr agent rename $pane $name)")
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
if [ ${#missing[@]} -eq 0 ]; then
  published="$root/sessions/$(pane_pi).json"
  # herdr reports the arguments it was asked to start with and may still hold the old pi's session, so ask the new pi.
  if wait_for "$check_wait" test -f "$published"; then
    opened=$(jq -r .sessionFile "$published")
    [ "$opened" = "$session" ] || missing+=("the same session file (pi opened $opened)")
    [ "$(jq -r .loaded "$published")" = "$(jq -r .installed "$published")" ] ||
      missing+=("the installed version (loaded $(jq -r .loaded "$published"), installed $(jq -r .installed "$published"))")
  else
    say "note: $label publishes no state (installed Pibbi too old?), so its version was not checked"
    tr '\0' '\n' <"/proc/$(pane_pi)/cmdline" 2>/dev/null | grep -qxF -- "$session" || missing+=("the same session file (not in pi's arguments)")
  fi
fi
# Another conversation is open here: its mail stays held.
if [[ ${missing[*]-} == *"the same session file"* ]] && [ -n "$(pane_pi)" ] && [ ${#boxes[@]} -gt 0 ]; then
  resume+=" (mail is held until then: $mail_sh claim ${boxes[*]} in that pane)"
  boxes=()
fi
for box in ${boxes[@]+"${boxes[@]}"}; do
  HERDR_PANE_ID=$pane bash "$mail_sh" claim "$box" && [ "$(cat "$mail_root/$box/pane")" = "$pane" ] || missing+=("the inbox $box (mail.sh claim $box in pane $pane)")
done
[ ${#missing[@]} -eq 0 ] || fail "$label is not back. Missing: $(printf '%s; ' "${missing[@]}")"
rm -f "$failed_file"
echo "restarted $label: same conversation, pane $pane, pid $(pane_pi)${boxes[0]:+, inbox ${boxes[*]}}"
