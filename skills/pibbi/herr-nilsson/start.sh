#!/bin/bash
# The one way to start a session: a tab (never focused) in a workspace, a pi agent in it, and its first prompt.
#
#   start.sh <name> <workspace> <tab label> <prompt> [dir]      (dir: default the current one)
#
# Exit 0 only when a turn has begun (the agent works, or its session file has a user message) and the agent has the
# name. Otherwise exit 1 with the failed check on stderr, after one retry of the failed step: in the same session
# while it lives, else in a fresh tab once the first is closed. A prompt that may have run is never sent twice. On
# final failure the tab is closed only when no turn can have begun. Refused at once: a name herdr already has, or one
# with an unexpired ${XDG_STATE_HOME:-~/.local/state}/pibbi/restarting/<name>.json mark, and an implementation session
# (spec<n>-owner) whose issue David has not approved in the repo of [dir] (scripts/approvals.ts), unless the dispatcher
# is starting the proposal of exactly that issue (<owner_repo>.proposal.json beside the record), whose session asks him.
# PIBBI_START_WAIT=<seconds> overrides the waits for a ready agent and for the turn (30 each).
set -uo pipefail

[ $# -ge 4 ] && [ $# -le 5 ] || { echo "usage: start.sh <name> <workspace> <tab label> <prompt> [dir]" >&2; exit 2; }
name=$1 ws=$2 label=$3 prompt=$4 dir=${5:-$PWD}
wait=${PIBBI_START_WAIT:-30}
mark="${XDG_STATE_HOME:-$HOME/.local/state}/pibbi/restarting/$name.json"
tab='' pane='' session='' err='' sent=0 keep=0 # keep: a turn has begun or may have

die() { echo "$*" >&2; exit 1; }
# shellcheck source=agent-checks.sh
source "$(dirname "${BASH_SOURCE[0]}")/agent-checks.sh"
named() { has_name "$(agent)" "$name"; }
keep_name() { named || { herdr agent rename "$pane" "$name" >/dev/null 2>&1; named; }; }
note_session() { # the agent's session file, kept when the agent is gone
  local file
  file=$(field 'select(.agent_session.kind == "path") | .agent_session.value' "${1:-null}")
  session=${file:-$session}
}
ready() {
  local a
  a=$(agent)
  note_session "$a"
  agent_ready "$a" "idle done"
}
begun() {
  local a
  a=$(agent)
  note_session "$a"
  case $(field .agent_status "${a:-null}") in working | blocked) return 0 ;; esac
  # pi writes the file with the first message, so no file means no turn.
  [ -n "$session" ] && grep -q '"role":"user"' "$session" 2>/dev/null
}
# Raw: a session that did not start has no finished row, so `tingfinn close` would refuse.
close_tab() {
  [ -n "$tab" ] || return 0
  herdr tab close "$tab" >/dev/null 2>&1 || return 1
  tab='' pane='' session=''
}

launch() { # the tab, the agent in it and its readiness; what is already there is kept
  local out
  if [ -z "$pane" ]; then
    out=$(herdr tab create --workspace "$ws" --cwd "$dir" --label "$label" --no-focus 2>&1) || { err="tab create: $out"; return 1; }
    tab=$(jq -r '.result.tab.tab_id // empty' <<<"$out" 2>/dev/null)
    pane=$(jq -r '.result.root_pane.pane_id // empty' <<<"$out" 2>/dev/null)
    [ -n "$pane" ] || { err="tab create gave no pane: $out"; return 1; }
  fi
  if [ -z "$(agent)" ]; then
    out=$(herdr agent start "$name" --kind pi --pane "$pane" -- --mcp-project-servers allow 2>&1) || { err="agent start: $out"; return 1; }
  fi
  keep_name || { err="name: the agent in pane $pane is not named $name"; return 1; }
  wait_for "$wait" ready || { err="ready: the agent in pane $pane is not ready for a prompt"; return 1; }
}
relaunch() { # launch again: the same session while it lives, else a fresh tab once the first is closed
  if [ -z "$pane" ] || [ -z "$(agent)" ]; then
    close_tab || { err="$err; and tab $tab could not be closed, so no second one was made"; return 1; }
  fi
  launch
}

send() { # the prompt, then the turn
  local out rc
  keep_name || { err="name: the agent in pane $pane is not named $name"; return 1; }
  out=$(herdr agent prompt "$name" "$prompt" 2>&1)
  rc=$?
  if [ "$rc" != 0 ] && grep -q agent_not_ready <<<"$out"; then # herdr's word that nothing was sent
    err="prompt: $out"
    return 1
  fi
  sent=1
  wait_for "$wait" begun && return 0
  err="turn: no turn began within ${wait}s of the prompt"
  [ "$rc" = 0 ] || err="prompt: $out"
  # Without a session file there is no telling whether it ran.
  [ -n "$session" ] || keep=1
  return 1
}

ran() { [ "$sent" = 1 ] && begun; }

fail() {
  if [ "$keep" = 1 ] || ran; then
    die "$err (a turn has begun or may have: the session is left in tab $tab)"
  fi
  close_tab || die "$err (tab $tab could not be closed)"
  die "$err"
}

expires=$(jq -r '.expires // 0' "$mark" 2>/dev/null)
[ "${expires:-0}" -le "$(now_ms)" ] || die "refused: $name is being restarted ($mark)"
agents=$(herdr agent list 2>&1) || die "herdr agent list: $agents"
jq -e --arg n "$name" 'any(.result.agents[]; .name == $n) | not' <<<"$agents" >/dev/null || die "refused: herdr already has an agent named $name"

if [[ $name =~ ^spec([1-9][0-9]*)(-[A-Za-z0-9._-]+)?-owner$ ]]; then
  n=${BASH_REMATCH[1]}
  record=$(cd "$dir" && "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/approvals.ts" read 2>&1) || die "refused: $record"
  proposal=$(jq -r '.file' <<<"$record")
  proposal=${proposal%.approvals.json}.proposal.json
  jq -e --argjson n "$n" 'any(.entries[]; .issue == $n and (.ended | not))' <<<"$record" >/dev/null ||
    { [ "$name" = "spec$n-owner" ] && jq -e --argjson n "$n" '.starting == true and .issue == $n' "$proposal" >/dev/null 2>&1; } ||
    die "refused: David has not approved the start of #$n (dispatch.sh --approve $n)"
fi

launch || relaunch || fail
if ! send && ! ran; then
  [ "$keep" = 0 ] || fail
  relaunch || ran || fail
  ran || send || ran || fail
fi
keep=1
keep_name || keep_name || { err="name: a turn began, but the agent in pane $pane is not named $name (herdr agent rename $pane $name)"; fail; }
