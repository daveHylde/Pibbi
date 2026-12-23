#!/bin/bash
# One look for a new green main of the installed Pibbi and, if there is one, the rollout of it: `pi update` of Pibbi
# only, then a restart (restart.sh) of each session still on old code. extensions/rollout.ts starts it, detached,
# from every interactive session; no arguments.
#
# One per machine: an flock on ${XDG_STATE_HOME:-~/.local/state}/pibbi/rollout.lock is held until it ends, and a look
# within PIBBI_ROLLOUT_STAMP_S (270) of the last one does nothing. Green: the smoke workflow on main succeeded for that
# exact commit. A commit that main moved to during the update has to be green too before any restart.
#
# A wizard open in any session on this machine, David's own too (peers.sh wizards), holds the update and the restarts:
# looked at before the update and again before any restart, and left for the next look. Logged once.
#
# Targets: live sessions that publish state (pibbi/sessions/<pid>.json), are agent sessions, run old code and are not
# named herr-nilsson*. First alone: a session that failed last time, else one that is safe with no mail waiting (what
# "no session waits for it" means here), idle longest first; with none, the first to become so, and after
# PIBBI_ROLLOUT_IDLE_WAIT (600) one busy session is drained. Once it is confirmed back, the others all drain at once,
# but quit one at a time (restart.sh --turn), each once the one before is confirmed back. Then herr-nilsson and last
# tingfinn (restart-board.sh) are restarted; a tingfinn too old to be asked is only logged.
#
# Before all of them, the sessions an earlier rollout quit and did not get back (pibbi/failed/<name>.json) are started
# again (restart.sh --retry), unless their conversation is open somewhere, another session has their name or their pane
# is closed; not while their pane is focused or their old pi is still quitting. One that fails twice is not tried a third time, so it cannot stop every rollout.
#
# Left alone: a session started with --api-key, as the key is lost if the new pi does not start, and one parked (a
# decisions file's `parked` on this machine, with no `machine`; one parked from elsewhere with `--machine` is not seen
# here, #547), which is restarted by the first look after it is dropped from there.
#
# David's own sessions (no claimed inbox, in herdr, publishing state) come at any time after the first, one at a time: safe, idle for
# PIBBI_ROLLOUT_OWN_IDLE (600) and not focused (restart.sh --unfocused reads that again right before the quit), never
# drained. Not before a first session is confirmed back for this version; with no agent session on old code, one of
# them is the first, before herr-nilsson and tingfinn. One that is not ready is left for the next look, never waited for.
#
# A refusal (restart.sh quit nothing, or the pane was closed) is left for the next look. A
# failure (the old pi accepted the quit, its pane is there, and the new pi is not back or publishes no state) stops
# the rollout: drains are called off, restarts already past the quit finish, herr-nilsson is mailed once, and the commit
# is not tried again. With no live herr-nilsson here, the mail goes over ssh to one on a `herdr machine list` machine;
# with none reached, or no tingfinn running here (which pings for a stopped rollout), it is also shown through `notice`
# in rollout.json in every live session (extensions/rollout.ts), without a tingfinn as a desktop notification too.
# pibbi/rollout.json shows the state, pibbi/rollout.log what happened.
set -uo pipefail

main() {
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  # shellcheck source=agent-checks.sh
  source "$here/agent-checks.sh" # now_ms
  pkg=$(cd "$here/../../.." && pwd)
  state="${XDG_STATE_HOME:-$HOME/.local/state}"
  root="$state/pibbi"
  mail_root="$state/herr-nilsson/mail"
  status="$root/rollout.json"
  turn="$root/rollout.turn"
  # pi leaves this beside an install whose dependencies it did not finish; only another `pi update` completes it.
  incomplete="$(dirname "$pkg")/.$(basename "$pkg").pi-update-incomplete"
  agent_git="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/git/"
  drain_wait=${PIBBI_ROLLOUT_DRAIN_WAIT:-3600}
  idle_wait=${PIBBI_ROLLOUT_IDLE_WAIT:-600}
  own_idle=${PIBBI_ROLLOUT_OWN_IDLE:-600}
  own_every=${PIBBI_ROLLOUT_OWN_EVERY_S:-10} # between looks at David's own while the others drain
  ci_wait=${PIBBI_ROLLOUT_CI_WAIT:-3600}
  poll=${PIBBI_ROLLOUT_POLL_S:-10}

  mkdir -p "$root" || exit 1
  exec 9>"$root/rollout.lock"
  flock -n 9 || exit 0
  local stamp="$root/rollout.stamp" last
  last=$(stat -c %Y "$stamp" 2>/dev/null || echo 0)
  [ $(($(date +%s) - last)) -ge "${PIBBI_ROLLOUT_STAMP_S:-270}" ] || exit 0
  touch "$stamp"
  exec >>"$root/rollout.log" 2>&1
  # Only an installed Pibbi is updated: a checkout is somebody's work.
  [[ $pkg == "$agent_git"* ]] || exit 0
  # restart.sh refuses the caller's own pane: the session that started this is restarted like any other.
  unset HERDR_PANE_ID

  previous=$(cat "$status" 2>/dev/null)
  failed=$(jq -c '.failed // null' <<<"$previous" 2>/dev/null) || failed=null
  [ -n "$failed" ] || failed=null
  sessions='{}'
  notice=""
  local failed_version installed tip before
  failed_version=$(jq -r '.version // empty' <<<"$failed")
  installed=$(head_of) || exit 0
  tip=$(timeout 60 git -C "$pkg" ls-remote origin refs/heads/main 2>/dev/null | cut -f1)
  [ -n "$tip" ] || exit 0

  # A fresh one is an update at work.
  [ -z "$(find "$incomplete" -mmin -10 2>/dev/null)" ] || exit 0
  if [ "$installed" != "$tip" ] || [ -e "$incomplete" ]; then
    [ "$tip" != "$failed_version" ] && green "$tip" && no_wizard || exit 0
    version=$tip
    write updating
    log "main is green at ${tip:0:7}: updating Pibbi from ${installed:0:7}"
    before=$installed
    (cd "$HOME" && timeout 600 pi update --extension "git:${pkg#"$agent_git"}" --no-approve 9>&-) || finish update-failed "pi update failed"
    installed=$(head_of)
    [ ! -e "$incomplete" ] || finish update-failed "pi update left an incomplete install"
    [ "$installed" != "$before" ] || [ "$before" = "$tip" ] || finish update-failed "pi update left Pibbi at ${before:0:7}"
    version=$installed
    [ "$installed" != "$failed_version" ] || finish done ""
    [ "$installed" = "$tip" ] || wait_green
    # One opened meanwhile: `unfinished` makes the next look come back for the restarts.
    no_wizard || { write unfinished; exit 0; }
  else
    version=$installed
    [ "$installed" != "$failed_version" ] && still_old && green "$installed" && no_wizard || exit 0
    log "sessions still run older code than ${installed:0:7} or are not back"
  fi

  carry
  list_unpublished
  # With no agent session on old code, one of David's goes first, before herr-nilsson and tingfinn.
  restart_failed
  [ -n "$(targets)" ] || restart_own
  stop_on_failure
  [ "$first_back" = 1 ] || restart_first
  restart_rest
  restart_own
  stop_on_failure
  end_rollout
}

log() { echo "$(date -Is) $*"; }
head_of() { git -C "$pkg" rev-parse HEAD 2>/dev/null; }

# Fails while a wizard is open on this machine; a check that itself fails holds nothing.
no_wizard() {
  local open held="$root/rollout.held"
  open=$(bash "$here/peers.sh" wizards)
  [ $? = 3 ] || { rm -f "$held"; return 0; }
  [ "$open" = "$(cat "$held" 2>/dev/null)" ] || log "held while a wizard is open: ${open//$'\n'/; }"
  echo "$open" >"$held"
  return 1
}

# 0 green, 1 red, 2 still running, without a run, or unreadable.
green() {
  local runs
  runs=$(cd "$pkg" && timeout 60 gh run list --commit "$1" --branch main --workflow smoke.yml --json status,conclusion 9>&-) || return 2
  case $(jq -r '[.[] | select(.conclusion != "cancelled" and .conclusion != "skipped")]
      | if any(.status == "completed" and .conclusion != "success") then "red"
        elif length > 0 and all(.status == "completed") then "green" else "wait" end' <<<"$runs") in
    green) return 0 ;;
    red) return 1 ;;
    *) return 2 ;;
  esac
}
wait_green() {
  local end=$((SECONDS + ci_wait)) rc
  write waiting-ci
  log "main moved during the update: waiting for CI on ${installed:0:7}"
  while :; do
    green "$installed"
    rc=$?
    [ "$rc" != 0 ] || return 0
    [ "$rc" != 1 ] || finish ci-red "CI is red on ${installed:0:7}: no session is restarted"
    [ "$SECONDS" -lt "$end" ] || finish ci-timeout "CI on ${installed:0:7} did not finish within ${ci_wait}s"
    sleep "$poll"
  done
}

# rollout.json, atomically.
write() { # <phase> [error]
  jq -n --arg version "${version:-}" --arg phase "$1" --arg error "${2:-}" --argjson failed "$failed" --argjson sessions "$sessions" \
    --argjson updated "$(now_ms)" --arg notice "$notice" \
    '{version: $version, phase: $phase, error: (if $error == "" then null else $error end), updated: $updated, sessions: $sessions, failed: $failed,
      notice: (if $notice == "" then null else $notice end)}' \
    >"$status.$$.tmp" && mv "$status.$$.tmp" "$status"
}
mark() { # <name> <pane> <status> [error]
  sessions=$(jq -c --arg n "$1" --arg p "$2" --arg s "$3" --arg e "${4:-}" \
    '.[$n] = {pane: $p, status: $s, error: (if $e == "" then null else $e end)}' <<<"$sessions")
}
finish() { # <phase> <error>
  write "$1" "$2"
  log "${2:-$1}"
  exit 0
}

started_at() {
  local stat
  stat=$(cat "/proc/$1/stat" 2>/dev/null) || return 1
  stat=${stat##*) }
  # shellcheck disable=SC2086
  set -- $stat
  echo "${20}"
}
pane_pi() { herdr pane process-info --pane "$1" 2>/dev/null | jq -r '[.result.process_info.foreground_processes[] | select(.name == "pi")][0].pid // empty'; }
# The state files of live processes.
published() {
  local file state_json pid
  for file in "$root"/sessions/*.json; do
    state_json=$(jq -c . "$file" 2>/dev/null) || continue
    pid=$(jq -r .pid <<<"$state_json")
    [ "$(started_at "$pid")" = "$(jq -r .started <<<"$state_json")" ] || continue
    # Not carried on by a failed start, as it is never written to disk.
    tr '\0' '\n' <"/proc/$pid/cmdline" 2>/dev/null | grep '^--api-key' >/dev/null && state_json=$(jq -c '.loaded = null' <<<"$state_json")
    echo "$state_json"
  done
}
# A session parked with no `machine` in any repo's decisions file here is left alone until it is dropped from parked.
parked() { # <herdr agent name>
  local file
  [ -n "$1" ] || return 1
  for file in "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"/herr-nilsson/*.decisions.json; do
    jq -r '.parked[]? | select((.machine // "") == "") | .name' "$file" 2>/dev/null
  done | grep -qixF -- "$1"
}
agent_name() { herdr agent get "$1" 2>/dev/null | jq -r '.result.agent.name // empty'; } # <pane>
# The sessions to restart, idle longest first.
targets() {
  local state_json pane
  published | jq -sc --arg v "$installed" \
    '[.[] | select(.agentSession and .pane != null and .loaded != null and .loaded != $v and ((.name // "") | startswith("herr-nilsson") | not))]
     | sort_by(.idleSince // infinite) | .[]' |
    while read -r state_json; do
      pane=$(jq -r .pane <<<"$state_json")
      [ "$(pane_pi "$pane")" = "$(jq -r .pid <<<"$state_json")" ] && ! parked "$(agent_name "$pane")" && echo "$state_json"
    done
}
list_unpublished() {
  local panes pane name
  panes=$(published | jq -r '.pane // empty')
  while IFS=$'\t' read -r pane name; do
    [ -n "$pane" ] || continue
    grep -qxF "$pane" <<<"$panes" && continue
    log "not restarted, publishes no state: $name (pane $pane)"
    mark "$name" "$pane" no-state
  done < <(herdr agent list 2>/dev/null | jq -r '.result.agents[] | select(.agent == "pi") | [.pane_id, .name // .pane_id] | @tsv')
}

# <name> <why>: a failure stops the rollout. The first one of a rollout replaces what the last one saved.
blame() {
  [ -n "$failures" ] || failed=$(jq -nc --arg v "$version" '{version: $v, names: []}')
  failed=$(jq -c --arg n "$1" '.names += [$n]' <<<"$failed")
  failures+="$1: $2"$'\n'
}
# <pane>: restart.sh kept what a start of its session needs, so it asked for the quit.
quit_kept() { cat "$root"/failed/*.json 2>/dev/null | jq -se --arg p "$1" 'any(.[]; .pane_id == $p)' >/dev/null; }
# <name> <pane> <exit code> <output file>: ok, refused or failed, in $outcome and $why.
judge() {
  local new
  why=$(grep '^restart.sh: ' "$4" | grep -v '^restart.sh: \(session\|resume by hand\|note\):' | tail -n 1)
  why=${why#restart.sh: }
  cat "$4"
  if [ "$3" = 0 ]; then
    new=$(pane_pi "$2")
    if [ -n "$new" ] && [ -f "$root/sessions/$new.json" ]; then
      outcome=ok why=""
    else
      outcome=failed why="the new pi publishes no state"
    fi
  elif [ "$3" = 1 ] || ! herdr pane get "$2" >/dev/null 2>&1 || { [ "$3" != 4 ] && ! quit_kept "$2"; }; then
    outcome=refused
  else
    outcome=failed
  fi
  case $outcome in
    ok)
      mark "$1" "$2" restarted
      failed=$(jq -c --arg n "$1" 'if . == null then . else .names -= [$n] end' <<<"$failed")
      ;;
    refused) mark "$1" "$2" refused "$why" ;;
    failed)
      mark "$1" "$2" failed "$why"
      blame "$1" "$why. $(grep '^restart.sh: resume by hand:' "$4" | sed 's/^restart.sh: //')"
      ;;
  esac
  log "$1: $outcome${why:+: $why}"
}
stop_on_failure() { [ -z "$failures" ] || tell; }
tell() {
  local message mailed=0 board=0
  message="Pibbi rollout of ${version:0:7} stopped on $HOSTNAME, and this commit is not tried again. ${failures%$'\n'} Log: $root/rollout.log"
  write failed "${failures%$'\n'}"
  # A herr-nilsson leaves telling the user to its board, which does not see this machine.
  mail_here "$message" || mail_there "$message Nothing on your machine has told the user yet: pass it on." || mailed=1
  board_runs || board=1
  if [ "$mailed$board" != 00 ]; then
    log "no herr-nilsson reached or no tingfinn runs: notifying"
    notice=$message
    write failed "${failures%$'\n'}"
    [ "$board" = 0 ] || notify-send -u critical "Pibbi rollout stopped" "$message" || log "no desktop notification"
  fi
  exit 1
}
board_runs() {
  local pane
  for pane in $(herdr pane list 2>/dev/null | jq -r '.result.panes[] | select(.label // "" | test("(^|\\] )tingfinn$")) | .pane_id'); do
    herdr pane process-info --pane "$pane" 2>/dev/null | jq -e 'any(.result.process_info.foreground_processes[]; .name == "tingfinn")' >/dev/null && return 0
  done
  return 1
}
# Mail every herr-nilsson inbox on this machine; true when one of them has a running reader.
mail_here() { # <message>
  local box name live reached=1
  live=$(herdr agent list 2>/dev/null | jq -r '.result.agents[].name // empty')
  for box in "$mail_root"/herr-nilsson-*/; do
    [ -f "$box/pane" ] || continue
    name=$(basename "$box")
    # Local only: mail_there does the other machines.
    if PIBBI_MAIL_FORWARDED=1 bash "$here/mail.sh" send "$name" "$1"; then
      grep -qxF "$name" <<<"$live" && reached=0
    else
      log "could not mail $name"
    fi
  done
  return "$reached"
}
# The same to the running herr-nilssons of the saved machines, with their own mail.sh over ssh: `herdr --machine`
# only forwards herdr's API, and a prompt would be typed into the editor.
mail_there() { # <message>
  local label target name send reached=1
  while IFS=$'\t' read -r label target; do
    [ -n "$target" ] || continue
    while read -r name; do
      [[ $name =~ ^herr-nilsson-[a-z0-9_-]+$ ]] || continue
      send="test -f \"\${XDG_STATE_HOME:-\$HOME/.local/state}/herr-nilsson/mail/$name/pane\" && bash \"\$HOME/.pi/agent/git/${pkg#"$agent_git"}/skills/pibbi/herr-nilsson/mail.sh\" send $name \"\$(cat)\""
      if timeout 60 ssh -o BatchMode=yes -o ConnectTimeout=10 -- "$target" "$send" <<<"$1" 9>&-; then
        log "mailed $name on $label"
        reached=0
      else
        log "could not mail $name on $label"
      fi
    done < <(timeout 30 herdr --machine "$label" agent list 2>/dev/null </dev/null 9>&- | jq -r '.result.agents[].name // empty')
  done < <(herdr machine list --json 2>/dev/null | jq -r '.[] | select(.enabled) | [.label, .target] | @tsv')
  return "$reached"
}

failures=""
first_back=0
# The sessions an earlier rollout quit and did not get back, one at a time.
restart_failed() {
  local file live open name pane label rc out="$root/rollout.$$.out"
  live=$(herdr agent list 2>/dev/null) || return 0
  for file in "$root"/failed/*.json; do
    [ -f "$file" ] && ! parked "$(jq -r .name "$file")" || continue
    name=$(basename "$file" .json) pane=$(jq -r .pane_id "$file")
    label=$(jq -r 'if .name == "" then .pane_id else .name end' "$file")
    open=$(published | jq -s --arg s "$(jq -r .session "$file")" 'any(.[]; .sessionFile == $s)')
    [ "$open" = true ] || [ "$(pane_pi "$pane")" != "$(jq -r .pid "$file")" ] || { log "still quitting: $label"; continue; }
    if [ "$open" = true ] || jq -e --arg s "$(jq -r .session "$file")" --arg n "$(jq -r .name "$file")" \
      'any(.result.agents[]; .agent_session.value == $s or ($n != "" and .name == $n))' <<<"$live" >/dev/null ||
      ! herdr pane get "$pane" >/dev/null 2>&1; then
      log "nothing to retry: $label is open again, its name is taken or its pane is closed"
      rm -f "$file"
      continue
    fi
    mark "$label" "$pane" restarting
    write first
    log "again: $label (pane $pane)"
    bash "$here/restart.sh" --unfocused --retry "$name" >"$out" 2>&1 </dev/null 9>&-
    rc=$?
    judge "$label" "$pane" "$rc" "$out"
    [ "$outcome" != failed ] || [ "$(jq '.retries // 0' "$file" 2>/dev/null || echo 0)" -lt 2 ] || rm -f "$file"
    # A pane in use holds nobody back.
    [ "$outcome" != refused ] || sessions=$(jq -c --arg n "$label" '.[$n].own = true' <<<"$sessions")
    rm -f "$out"
    [ "$outcome" != ok ] || first_back=1
    stop_on_failure
  done
}
restart_first() {
  local end=$((SECONDS + idle_wait)) all pick mode name pane out rc refused=" "
  while :; do
    all=$(targets | jq -c --arg r "$refused" 'select(.pane as $p | $r | contains(" \($p) ") | not)')
    [ -n "$all" ] || return 0
    mode=drain
    pick=$(jq -sc --argjson failed "$failed" '[.[] | select(.name as $n | ($failed.names // []) | index($n))][0] // empty' <<<"$all")
    if [ -z "$pick" ]; then
      mode=now
      pick=$(jq -c 'select(.safe)' <<<"$all" | while read -r pick; do
        [ -n "$(ls "$mail_root/$(jq -r .name <<<"$pick")/new" 2>/dev/null)" ] || { echo "$pick"; break; }
      done)
    fi
    if [ -z "$pick" ] && [ "$SECONDS" -ge "$end" ]; then
      mode=drain
      pick=$(head -n 1 <<<"$all")
    fi
    if [ -z "$pick" ]; then
      write first
      sleep "$poll"
      continue
    fi
    name=$(jq -r .name <<<"$pick") pane=$(jq -r .pane <<<"$pick")
    mark "$name" "$pane" restarting
    write first
    log "first: $name (pane $pane)"
    out="$root/rollout.$$.out"
    if [ "$mode" = drain ]; then
      bash "$here/restart.sh" --drain --with-caller --wait "$drain_wait" "$pane" >"$out" 2>&1 9>&-
    else
      bash "$here/restart.sh" "$pane" >"$out" 2>&1 9>&-
    fi
    rc=$?
    judge "$name" "$pane" "$rc" "$out"
    rm -f "$out"
    case $outcome in
      ok) return 0 ;;
      failed) tell ;;
      refused) refused+="$pane " ;;
    esac
  done
}

# Only drains: a restart that has marked its session is past the point of no return and finishes.
call_off() { # <pane> <old pid>
  local name
  kill -0 "$2" 2>/dev/null || return 0
  name=$(herdr agent list 2>/dev/null | jq -r --arg p "$1" '.result.agents[] | select(.pane_id == $p) | .name // empty')
  [ -f "$root/restarting/${name:-restart-$(tr -c 'a-z0-9\n' - <<<"${1,,}")}.json" ] ||
    bash "$here/restart.sh" --drain-off "$1" >/dev/null 2>&1
}
restart_rest() {
  restart_own
  stop_on_failure
  # With no first session confirmed, nobody else is touched.
  ! jq -e 'any(.[]; .status == "restarted")' <<<"$sessions" >/dev/null || drain_all < <(targets)
  restart_watchers
}
# The sessions on stdin (JSON lines) drain at once and quit one at a time; David's own take a turn between them.
drain_all() {
  local state_json name pane child rc own_at=$((SECONDS + own_every))
  local -A names=() panes=() olds=()
  rm -f "$turn"
  while read -r state_json; do
    [ -n "$state_json" ] || continue
    name=$(jq -r .name <<<"$state_json") pane=$(jq -r .pane <<<"$state_json")
    mark "$name" "$pane" restarting
    bash "$here/restart.sh" --drain --with-caller --wait "$drain_wait" --turn "$turn" "$pane" >"$root/rollout.$$.$pane.out" 2>&1 9>&- &
    child=$!
    names[$child]=$name panes[$child]=$pane olds[$child]=$(jq -r .pid <<<"$state_json")
  done
  write rest
  while [ ${#names[@]} -gt 0 ]; do
    for child in "${!names[@]}"; do
      if kill -0 "$child" 2>/dev/null; then
        [ -z "$failures" ] || call_off "${panes[$child]}" "${olds[$child]}"
        continue
      fi
      wait "$child"
      rc=$?
      pane=${panes[$child]}
      judge "${names[$child]}" "$pane" "$rc" "$root/rollout.$$.$pane.out"
      rm -f "$root/rollout.$$.$pane.out"
      # After a failure the turn stays taken, so nobody else quits.
      [ "$outcome" = failed ] || [ "$(cat "$turn" 2>/dev/null)" != "$pane" ] || rm -f "$turn"
      unset "names[$child]"
      write rest
    done
    if [ -z "$failures" ] && [ "$SECONDS" -ge "$own_at" ] && (set -C; echo own >"$turn") 2>/dev/null; then
      restart_own
      own_at=$((SECONDS + own_every))
      [ -n "$failures" ] || rm -f "$turn"
    fi
    sleep 0.2
  done
  rm -f "$turn"
  stop_on_failure
}

# David's own sessions that can be restarted right now, one JSON line each with its `label`; one that failed last
# time first, then idle longest.
own_ready() {
  local state_json pane found
  published | jq -sc --arg v "${installed:-}" --argjson before "$(($(now_ms) - own_idle * 1000))" \
    '[.[] | select((.agentSession | not) and .pane != null and .loaded != null and .loaded != $v and .safe
      and .idleSince != null and .idleSince <= $before)] | sort_by(.idleSince) | .[]' |
    while read -r state_json; do
      pane=$(jq -r .pane <<<"$state_json")
      [ "$(pane_pi "$pane")" = "$(jq -r .pid <<<"$state_json")" ] || continue
      found=$(herdr agent get "$pane" 2>/dev/null | jq -c '.result.agent // empty')
      ! parked "$(jq -r '.name // empty' <<<"$found")" || continue
      jq -e '.focused == false and ((.name // "") | startswith("herr-nilsson") | not)' <<<"${found:-null}" >/dev/null &&
        jq -c --arg label "$(jq -r '.name // .pane_id' <<<"$found")" '.label = $label' <<<"$state_json"
    done |
    jq -sc --argjson failed "${failed:-null}" 'sort_by(.label as $l | ($failed.names // []) | index($l) == null) | .[]'
}
own_tried=" "
# One at a time, so the first is alone. Never drained, so never carried on either.
restart_own() {
  local pick label pane out rc
  # Not before a first session is confirmed back; with no agent session on old code, one of these is it.
  jq -e 'any(.[]; .status == "restarted")' <<<"$sessions" >/dev/null || [ -z "$(targets)" ] || return 0
  while :; do
    pick=$(own_ready | jq -c --arg t "$own_tried" 'select(.pane as $p | $t | contains(" \($p) ") | not)' | head -n 1)
    [ -n "$pick" ] || return 0
    label=$(jq -r .label <<<"$pick") pane=$(jq -r .pane <<<"$pick")
    own_tried+="$pane "
    mark "$label" "$pane" restarting
    write own
    log "own session: $label (pane $pane)"
    out="$root/rollout.$$.out"
    bash "$here/restart.sh" --unfocused "$pane" >"$out" 2>&1 </dev/null 9>&-
    rc=$?
    judge "$label" "$pane" "$rc" "$out"
    # One of David's own never holds herr-nilsson and tingfinn back.
    sessions=$(jq -c --arg n "$label" '.[$n].own = true' <<<"$sessions")
    rm -f "$out"
    [ "$outcome" != failed ] || return 0
  done
}

end_rollout() {
  if jq -e 'any(.[]; .status == "refused")' <<<"$sessions" >/dev/null; then
    write unfinished
  else
    write done
  fi
}

# herr-nilsson and tingfinn watch the others: restarted last, once every other restart has ended, and not after a
# failure, so they come up on code the others already run.
nilssons() {
  local state_json
  published | jq -c --arg v "$installed" \
    'select(.agentSession and .pane != null and .loaded != null and .loaded != $v and ((.name // "") | startswith("herr-nilsson")))' |
    while read -r state_json; do
      [ "$(pane_pi "$(jq -r .pane <<<"$state_json")")" = "$(jq -r .pid <<<"$state_json")" ] && echo "$state_json"
    done
}
# A session on old code (one of David's only when it can be restarted now), one that was quit and is not back, or a
# tingfinn an earlier look at this commit left.
still_old() {
  local file
  for file in "$root"/failed/*.json; do
    [ -f "$file" ] && ! parked "$(jq -r .name "$file")" && return 0
  done
  [ -n "$(targets)$(nilssons)$(own_ready)" ] || jq -e --arg v "$installed" \
    '.version == $v and .phase == "unfinished" and (.sessions.tingfinn.status // "refused") == "refused"' <<<"$previous" >/dev/null 2>&1
}
# What an earlier look at this commit already did is kept: tingfinn is not restarted twice.
carry() {
  local done_before
  done_before=$(jq -c --arg v "$version" \
    'select(.version == $v) | .sessions | with_entries(select(.value.status == "restarted" or .value.status == "too-old"))' \
    <<<"$previous" 2>/dev/null)
  [ -z "$done_before" ] || sessions=$done_before
}
restart_watchers() {
  # Not before the first session is confirmed back; with none to restart there is nothing to wait for.
  jq -e 'any(.[]; .status == "restarted") or all(.[]; .status != "refused" or .own)' <<<"$sessions" >/dev/null || return 0
  drain_all < <(nilssons)
  restart_board
}
restart_board() {
  local out rc why result
  ! jq -e .tingfinn <<<"$sessions" >/dev/null || return 0
  write rest
  out=$(bash "$here/restart-board.sh" </dev/null 2>&1)
  rc=$?
  [ "$out" != "no tingfinn pane" ] || return 0
  echo "$out"
  why=$(sed -n 's/^restart-board.sh: //p' <<<"$out" | paste -sd';')
  case $rc in
    0) result=restarted why="" ;;
    2) result=too-old ;;
    3) result=failed ;;
    *) result=refused ;;
  esac
  mark tingfinn "" "$result" "$why"
  log "tingfinn: $result${why:+: $why}"
  if [ "$result" = restarted ]; then
    failed=$(jq -c 'if . == null then . else .names -= ["tingfinn"] end' <<<"$failed")
  elif [ "$result" = failed ]; then
    blame tingfinn "$why"
    tell
  fi
}

# Read whole before it runs: the update replaces this file.
main "$@"
exit
