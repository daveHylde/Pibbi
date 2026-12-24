#!/bin/bash
# board-up.sh: starts the repo's tingfinn beside herr-nilsson when it is not running (after a reboot herdr brings
# the panes back with nothing in the board's). herr-nilsson's Layout step 5 and his session's start run it.
#
#   board-up.sh <herr-nilsson pane>
#
# Run from the repo's checkout. It does nothing when a tingfinn runs in that pane's tab, or in a pane labelled
# tingfinn elsewhere on this repo's board files; else it starts one in the tab's empty pane labelled tingfinn, or
# splits one off, closing that one again if it cannot label it or start tingfinn in it. A running tingfinn is never
# stopped, and another repo's board never touched.
# Exit 1: no board, the last stderr line saying why; exit 2: bad arguments. Test seams: herdr and gh (which forge runs) come from PATH,
# BOARD_UP_WAIT is the seconds to wait for tingfinn to show.
set -uo pipefail
[ $# -eq 1 ] || { echo "usage: board-up.sh <herr-nilsson pane>" >&2; exit 2; }
me=$1
skill=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
die() { echo "board-up: $*" >&2; exit 1; }

checkout=$(git rev-parse --show-toplevel) || die "not in a git checkout"
forge=$skill/../../../scripts/bin/forge
# What the repo's files are named by: a Gitea repo's has its host before it.
repo=$("$forge" repo view --json nameWithOwner -q .nameWithOwner) && key=$("$forge" repo key "$repo") && [ -n "$key" ] ||
  die "cannot read the repository from forge"
board="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson/$key"

# One run at a time, so two never start two boards.
state="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/board-up"
mkdir -p "$state" && exec 9>"$state/$key.lock" && flock -w 600 9 || die "cannot lock $state"

tab=$(herdr pane get "$me" | jq -er .result.pane.tab_id) || die "cannot read pane $me from herdr"
panes=$(herdr pane list | jq -r --arg me "$me" '.result.panes[] | select(.pane_id != $me) | [.pane_id, .tab_id, .label // ""] | @tsv') ||
  die "cannot list herdr's panes"

info() { herdr pane process-info --pane "$1" | jq -ec .result.process_info; }
# The arguments of the tingfinn running in a pane's process info, one per line; fails when none runs.
tingfinn_args() { jq -er 'first(.foreground_processes[] | select((.argv[0] // "" | split("/") | last) == "tingfinn")) | .argv[]' <<<"$1"; }

empty=""
while IFS=$'\t' read -r pane in label; do
  [ -n "$pane" ] || continue
  [ "$in" = "$tab" ] || [ "$label" = tingfinn ] || continue
  p=$(info "$pane") || die "cannot read pane $pane from herdr"
  if args=$(tingfinn_args "$p"); then
    [ "$in" = "$tab" ] && exit 0
    grep -q "/${key//./\\.}\.decisions\.json$" <<<"$args" && exit 0
  elif [ "$in" = "$tab" ] && [ "$label" = tingfinn ]; then
    jq -e '.foreground_process_group_id == .shell_pid' <<<"$p" >/dev/null ||
      die "pane $pane, labelled tingfinn, runs $(jq -r '.foreground_processes[0].argv[0] // "?" | split("/") | last' <<<"$p")"
    empty=$pane
  fi
done <<<"$panes"

# drop WHY: die, closing the pane this run split off
split=""
drop() { [ -z "$split" ] || herdr pane close "$split" >/dev/null 2>&1; die "$@"; }

dash=$(bash "$skill/../../../tingfinn/build.sh") || exit 1

if [ -z "$empty" ]; then
  empty=$(herdr pane split "$me" --direction right --ratio 0.5 --cwd "$checkout" --no-focus | jq -er .result.pane.pane_id) ||
    die "cannot split a pane off $me"
  split=$empty
  herdr pane rename "$empty" tingfinn >/dev/null || drop "cannot label pane $empty"
fi
cmd="cd $(printf '%q' "$checkout") &&"
for a in "$dash" --decisions "$board.decisions.json" --sessions "$board.sessions.json" \
  --train "$skill/../merge-train/merge-train.sh" --dispatch "$skill/dispatch.sh"; do
  cmd+=" $(printf '%q' "$a")"
done
herdr pane run "$empty" "$cmd" >/dev/null || drop "cannot start tingfinn in pane $empty"

# Held until it shows: a run meanwhile would take the pane for empty.
end=$((SECONDS + ${BOARD_UP_WAIT:-30}))
until p=$(info "$empty") && tingfinn_args "$p" >/dev/null; do
  [ $SECONDS -lt $end ] || die "tingfinn did not start in pane $empty"
  sleep 0.2
done
