#!/bin/bash
# wizard step helper: runs one step of a wizard and records it in the state directory.
#
#   step.sh <state dir> <step id> <command>                        an agent's command, in the background
#   step.sh <state dir> <step id> --interactive <script> [tell]     a script the user types into, in its own pane
#   step.sh <state dir> <step id> --secret <name> --to <sink> [--secret …] [tell]
#                                                                   values the user pastes, in one pane
#
# Every step appends to <state dir>/stage.log a timestamped header and a footer carrying its exit code:
#   === step <id> start <ISO time> ===
#   $ <command, or the --interactive / --secret arguments>
#   …output…
#   === step <id> end <ISO time> exit <code> ===
# Last, <state dir>/steps/<id>.done is written with the exit code alone. Only then is <state dir>/running removed: a
# finished step must never be neither running nor done. The session's wizard_run tool blocks on both. While a step
# runs, <state dir>/running holds "<id> <pid>". The helper itself exits 0 whatever the step did: the code is in the
# log and the marker. A pane it was started in with exec closes with it.
#
# Whatever a step runs has the cap on processes and memory a bash command has; at it, everything it started is killed
# and the log says which limit, whether or not a session still waits.
#
# A command runs under `script` (a pty, so stderr and colours behave as in a terminal) and its output goes to the log.
#
# An interactive command has the pane to itself. Of what it shows, only its stderr is logged, so that the reason of a
# failure outlives the pane. Its stdout, which may be decrypted data, and the terminal's echo of what the user types go to
# the terminal alone; so does stderr while a program has the terminal in raw mode, where it echoes what is typed itself.
#
# A pane starts with <tell>, what to do there, and ends with the result: after a success it closes by itself a moment
# later, after a failure once the user has read why and pressed Enter.
#
# A secret is read with echo off and fed to its sink on stdin, without a newline: it is never in an argument, the
# environment, a temp file or the log, and the sink's output is discarded, as it may repeat the value. The sink is a
# shell command (`gh secret set NAME`, `pass insert -m path`), or env:<file>, which sets <name> in an env file made
# 0600. The step's output is one line, `received <name>, <n> chars, sink exit <code>`, and its exit code the sink's;
# a value that is empty or not one whole line is not stored (exit 1). Several secrets are asked for one after another, and
# the first that is not stored, or whose sink fails, ends the step.
set +xa
set -u
dir=$1 id=$2
mkdir -p "$dir/steps"
log=$dir/stage.log
rm -f "$dir/steps/$id.done"
printf '%s %s\n' "$id" "$$" >"$dir/running"

# `capped` is "$@" under the cap a bash command has (cap-run.ts): a stop at it is said on the output and, unless $1 is
# empty, added to the log $1. Without a node that can run that, "$@" as it is.
under_cap() {
	local run=(node --experimental-strip-types --no-warnings "${BASH_SOURCE[0]%/*}/cap-run.ts")
	capped=("${@:2}")
	! "${run[@]}" --probe </dev/null >/dev/null 2>&1 || capped=("${run[@]}" "$1" "${capped[@]}")
}

say() { printf '%s\n' "$*"; printf '%s\n' "$*" >>"$log"; }

finish() {
	trap '' INT TERM HUP
	printf '\n=== step %s end %s exit %s ===\n' "$id" "$(date -Iseconds)" "$1" >>"$log"
	printf '%s\n' "$1" >"$dir/steps/$id.done.tmp" && mv "$dir/steps/$id.done.tmp" "$dir/steps/$id.done"
	rm -f "$dir/running"
}

# Copies an interactive command's stderr to the pane and the log, as it comes: a prompt has no newline.
copy_stderr() {
	local LC_ALL=C first rest chunk typed=
	# what the command still says as it is stopped belongs in the log too
	trap '' INT TERM HUP QUIT
	while rest= && IFS= read -r -N 1 first; do
		IFS= read -r -t 0.01 -N 4096 rest
		chunk=$first$rest
		printf '%s' "$chunk" >&3
		if [[ $(stty -a <&3) == *-icanon* ]]; then
			# up to the end of this line, in case the terminal is set back before its last part is read
			typed=1
			[[ $chunk != *$'\n' ]] || typed=
			continue
		elif [[ -n $typed ]]; then
			[[ $chunk == *$'\n'* ]] || continue
			chunk=${chunk#*$'\n'} typed=
		fi
		printf '%s' "$chunk" >>"$log"
	done 3>&2 2>/dev/null
}

# Waits until the copy of stderr is whole, but not for a program left running that holds it, a browser say.
end_copy() {
	local i
	[[ -n $copier ]] || return
	exec 4>&-
	for ((i = 0; i < 50; i++)); do
		kill -0 "$copier" 2>/dev/null || break
		sleep 0.02
	done
	kill -KILL "$copier" 2>/dev/null
	copier=
}

interrupted() {
	trap '' INT TERM HUP
	# the pane was closed: what the step started must stop with it
	[[ ${1-} != HUP ]] || kill -HUP 0
	end_copy
	[[ -z ${tty-} ]] || stty "$tty"
	# the step itself is over and only its result still shows: closing the pane then is no interruption
	[[ -z $ended ]] || { finish "$code"; exit 0; }
	printf '\n'
	printf '\n' >>"$log"
	say "interrupted"
	finish 130
	exit 0
}

command_step() {
	local pid line shell=${SHELL:-/bin/sh}
	# the cap goes inside `script`, which stays outside it to relay what the command said up to the stop
	under_cap '' "$shell" -c "$1"
	printf -v line '%q ' "${capped[@]}"
	# the log gets the output without the pty's carriage returns; the pane gets it unbuffered, so prompts show
	exec 4> >(sed 's/\r$//' >>"$log")
	pid=$!
	SHELL=$BASH script -qefc "SHELL=$(printf %q "$shell") exec $line" /dev/null | tee /dev/fd/4
	code=${PIPESTATUS[0]}
	exec 4>&-
	wait "$pid"
}

# Waits for $1, what the pane's step runs, and takes its exit code. bash runs a trap only once its foreground child has
# ended, so the step runs in the background, where closing the pane ends it at once; its subshell gives it back the
# signals bash ignores there. Ctrl-C reaches the step itself, which may have to clean up: that is waited for.
await() {
	kid=$1
	while again=; wait "$kid"; code=$?; [[ -n $again ]]; do :; done
	kid=
	[[ -z $stopped ]] || interrupted
	ended=1
}

interactive_step() {
	under_cap "$log" bash -c "$1"
	printf 'interactive: only stderr is logged\n' >>"$log"
	exec 4> >(copy_stderr)
	copier=$!
	(trap - INT TERM HUP QUIT; exec "${capped[@]}") <&0 2>&4 4>&- &
	await $!
	end_copy
	((code == 0)) && printf '\nDone. This pane closes by itself.\n' || printf '\nIt failed: exit %s. ' "$code"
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
	# a pane closed before this value is stored is an interruption, whatever an earlier one ended with
	ended= code=1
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
			code=$?
		else
			under_cap "$log" bash -c "$sink"
			printf '%s' "$value" | (trap - INT TERM HUP QUIT; exec "${capped[@]}") >/dev/null 2>&1 &
			await $!
		fi
		say "received $name, ${#value} chars, sink exit $code"
	fi
	value=
	stty "$tty"
	tty=
}

ended= code=1 kid= stopped= again= copier=
trap '[[ -n $kid ]] || interrupted; again=1 stopped=1' INT
trap interrupted TERM
trap 'interrupted HUP' HUP
tell=
case $#:$3 in
3:*) shown=$3 ;;
*:--interactive) shown="$3 $4" tell=${5-} ;;
*)
	shown= i=3
	while [[ ${!i-} == --secret ]]; do
		shown+="${shown:+ }${*:i:4}"
		((i += 4))
	done
	tell=${!i-}
	;;
esac
# the command that opened the pane is of no use to the user; C0 characters could hide what follows
[[ -z $tell ]] || printf '\033[H\033[2J%s\n\n' "$(tr -d '\000-\010\013-\037' <<<"$tell" | fold -s -w "$(tput cols 2>/dev/null || echo 80)")"
printf '\n=== step %s start %s ===\n$ %s\n' "$id" "$(date -Iseconds)" "$shown" >>"$log"
case $#:$3 in
3:*) command_step "$3" ;;
*:--interactive) interactive_step "$4" ;;
*)
	i=3
	while [[ ${!i-} == --secret ]]; do
		j=$((i + 1)) k=$((i + 3))
		secret_step "${!j}" "${!k}"
		((code == 0)) || break
		((i += 4))
	done
	;;
esac
ended=1
if (($# > 3 && code)); then
	stty sane # the step may have left the terminal raw, where Enter is none
	# an Enter typed before now would close the pane unread
	while IFS= read -r -t 0.1 _; do :; done
	IFS= read -r -p "Press Enter to close this pane: " _
fi
finish "$code"
# the step is over: closing the pane now is no interruption
trap - INT TERM HUP
(($# == 3 || code)) || sleep 2
