#!/bin/bash
# wizard step helper: runs one step in the wizard's I/O shell and records it in the state directory.
#
#   step.sh <state dir> <step id> <command>                        an agent's command
#   step.sh <state dir> <step id> --human <instruction>            a human-action step: the user answers done or fail
#   step.sh <state dir> <step id> --secret <name> --to <sink>      a secret step: the user pastes a value
#
# Every step appends to <state dir>/stage.log a timestamped header and a footer carrying its exit code:
#   === step <id> start <ISO time> ===
#   $ <command, or the --human / --secret arguments>
#   …output…
#   === step <id> end <ISO time> exit <code> ===
# Last, <state dir>/steps/<id>.done is written with the exit code alone. The wizard agent's wizard_run tool blocks
# on that marker. While a step runs, <state dir>/running holds "<id> <pid>": wizard_run types nothing into a shell
# that is still waiting on a step. The helper itself exits 0 whatever the step did: the code is in the log and the marker.
#
# A command runs under `script` (a pty, so stderr and colours behave as in a terminal) and its output goes to the
# pane and the log. What the user types with echo off is in neither.
#
# A human-action step exits 0 for done, 1 for fail.
#
# A secret is read with echo off and fed to its sink on stdin, without a newline: it is never in an argument, the
# environment, a temp file or the log, and the sink's output is discarded, as it may repeat the value. The sink is a
# shell command (`gh secret set NAME`, `pass insert -m path`), or env:<file>, which sets <name> in an env file made
# 0600. The step's output is one line, `received <name>, <n> chars, sink exit <code>`, and its exit code the sink's;
# a value that is empty or not one whole line is not stored (exit 1).
set +xa
set -u
dir=$1 id=$2
mkdir -p "$dir/steps"
log=$dir/stage.log
rm -f "$dir/steps/$id.done"
printf '%s %s\n' "$id" "$$" >"$dir/running"

say() { printf '%s\n' "$*"; printf '%s\n' "$*" >>"$log"; }

finish() {
	printf '\n=== step %s end %s exit %s ===\n' "$id" "$(date -Iseconds)" "$1" >>"$log"
	# before the marker: whoever waits on it may run or set a step at once, which `running` refuses
	rm -f "$dir/running"
	printf '%s\n' "$1" >"$dir/steps/$id.done.tmp" && mv "$dir/steps/$id.done.tmp" "$dir/steps/$id.done"
}

interrupted() {
	trap '' INT TERM HUP
	[[ -z ${tty-} ]] || stty "$tty"
	printf '\n'
	printf '\n' >>"$log"
	say "interrupted"
	finish 130
	exit 0
}

command_step() {
	local pid
	# the log gets the output without the pty's carriage returns; the pane gets it unbuffered, so prompts show
	exec 4> >(sed 's/\r$//' >>"$log")
	pid=$!
	script -qefc "$1" /dev/null | tee /dev/fd/4
	code=${PIPESTATUS[0]}
	exec 4>&-
	wait "$pid"
}

human_step() {
	local answer=
	printf '\n%s\n\n' "$1"
	while [[ $answer != done && $answer != fail ]]; do
		IFS= read -r -p 'When you have finished, type done or fail: ' answer || answer=fail
	done
	say "answer: $answer"
	[[ $answer == done ]]
	code=$?
}

# Sets $name=$value in the env file $1, keeping its other lines. Rewritten in place: a temp file would hold the value.
env_sink() {
	local file=$1 entry line found= lines=() out=()
	[[ $file != '~/'* ]] || file=$HOME/${file:2}
	[[ $name =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || return 1
	if [[ $value =~ ^[A-Za-z0-9_./+=:@,-]*$ ]]; then
		entry=$name=$value
	else
		[[ $value != *\'* ]] || return 1
		entry="$name='$value'"
	fi
	umask 077
	if [[ -e $file ]]; then
		[[ -f $file && -r $file ]] && chmod 600 "$file" || return 1
		mapfile -t lines <"$file"
	fi
	for line in "${lines[@]}"; do
		if [[ $line =~ ^(export[[:space:]]+)?$name= ]]; then
			[[ -n $found ]] || out+=("${BASH_REMATCH[1]-}$entry")
			found=1
		else
			out+=("$line")
		fi
	done
	[[ -n $found ]] || out+=("$entry")
	printf '%s\n' "${out[@]}" >"$file"
}

# Reads the value with echo off and feeds the sink; anything else pasted is swallowed, not left for the shell.
secret_step() {
	local sink=$2 extra more= rc bytes
	# an inherited export attribute would put these in the sink's environment
	unset name value
	name=$1 value=
	tty=$(stty -g) || { say "secret $name not stored: no terminal"; code=1; return; }
	stty -echo
	printf 'Paste the value of %s and press Enter (no echo): ' "$name"
	IFS= read -r value
	stty -icanon
	while :; do
		extra=
		IFS= read -r -t 0.2 -n 4096 extra
		rc=$?
		[[ -z $extra ]] || more=1
		((rc == 0)) || break
	done
	stty icanon
	printf '\n'
	bytes=$(printf '%s' "$value" | wc -c)
	if [[ -z $value ]]; then
		say "secret $name not stored: nothing was pasted"
		code=1
	elif [[ -n $more ]]; then
		say "secret $name not stored: more than one line was pasted"
		code=1
	elif ((bytes >= 4095)); then
		say "secret $name not stored: the terminal cuts a line at 4095 bytes"
		code=1
	else
		if [[ $sink == env:* ]]; then
			env_sink "${sink#env:}" >/dev/null 2>&1
		else
			printf '%s' "$value" | bash -c "$sink" >/dev/null 2>&1
		fi
		code=$?
		say "received $name, ${#value} chars, sink exit $code"
	fi
	value=
	stty "$tty"
	tty=
}

trap interrupted INT TERM HUP
case $# in
3) shown=$3 ;;
4) shown="$3 $4" ;;
*) shown="$3 $4 $5 $6" ;;
esac
printf '\n=== step %s start %s ===\n$ %s\n' "$id" "$(date -Iseconds)" "$shown" >>"$log"
code=1
case $# in
3) command_step "$3" ;;
4) human_step "$4" ;;
*) secret_step "$4" "$6" ;;
esac
finish "$code"
