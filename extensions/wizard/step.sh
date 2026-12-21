#!/bin/bash
# wizard step helper: runs one agent step in the wizard's I/O shell and records it in the state directory.
#
#   step.sh <state dir> <step id> <command>
#
# The command runs under `script` (a pty, so stderr and colours behave as in a terminal) and its full output is
# appended to <state dir>/stage.log between a timestamped header and a footer carrying the exit code:
#   === step <id> start <ISO time> ===
#   $ <command>
#   …output…
#   === step <id> end <ISO time> exit <code> ===
# Last, <state dir>/steps/<id>.done is written with the exit code alone. The wizard agent's wizard_run tool blocks
# on that marker. The helper itself exits 0 whatever the step did: the code is in the log and the marker.
set -u
dir=$1 id=$2 cmd=$3
mkdir -p "$dir/steps"
log=$dir/stage.log
rm -f "$dir/steps/$id.done"
printf '\n=== step %s start %s ===\n$ %s\n' "$id" "$(date -Iseconds)" "$cmd" >>"$log"
script -qefc "$cmd" /dev/null | sed -u 's/\r$//' | tee -a "$log"
code=${PIPESTATUS[0]}
printf '\n=== step %s end %s exit %s ===\n' "$id" "$(date -Iseconds)" "$code" >>"$log"
printf '%s\n' "$code" >"$dir/steps/$id.done.tmp" && mv "$dir/steps/$id.done.tmp" "$dir/steps/$id.done"
