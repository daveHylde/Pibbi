#!/bin/bash
# Any herdr agent session's inbox: its messages land in a mail folder, never typed into its pane.
# `herdr agent prompt` types into the target's input field, so a message arriving while the user writes there
# would be sent along with their half-written text. The reader picks mail up without touching the editor: Pibbi's
# nilsson-inbox extension, a harness Stop hook (stop-hook) or a background `wait`.
#
#   mail.sh claim <name>        make <name>'s mailbox (any herdr agent name) and mark this herdr pane as its reader
#   mail.sh send <to> <text…>   deliver to <to>'s mailbox when it has one, else `herdr agent prompt <to> <text>`
#                               (exit 3, `agent_blocked`, when <to> shows an open selection dialog: never answered)
#                               <to> that is no live agent here and is one on a `herdr machine list` machine gets it
#                               there instead, from that machine's mail.sh over ssh (a failed one exits non-zero); a
#                               mailbox here keeps it here, except a herr-nilsson-* one
#   mail.sh take <name>         print and remove <name>'s waiting messages, oldest first, a blank line between
#   mail.sh wait <name> [secs]  block until <name> has mail, then take it; after secs without mail exit 0, silent
#   mail.sh stop-hook           Stop hook: block the stop with the mail of every mailbox this pane reads as the reason
#
# Mailbox: ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail/<name>/ with `pane` (the reader's pane ID) and
# tmp/, new/, cur/: a message is written to tmp/ and renamed into new/. `take` here renames it into cur/ and removes
# it; the nilsson-inbox extension removes it from new/ once its session has received it.
set -uo pipefail

root="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/mail"

usage() {
  sed -n '7,16p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

take() { # take DIR: print and remove the messages in DIR/new
  local dir=$1 f base first=1
  [ -d "$dir/new" ] || return 0
  for f in $(ls "$dir/new" 2>/dev/null | sort); do
    base=$(basename "$f")
    mv "$dir/new/$base" "$dir/cur/$base" 2>/dev/null || continue # another reader took it
    [ $first = 1 ] || printf '\n\n'
    first=0
    cat "$dir/cur/$base"
    rm -f "$dir/cur/$base"
  done
  [ $first = 1 ] || printf '\n'
}

# <to> that lives on another enabled machine and not here: that machine's own mail.sh delivers it, the installed one,
# and PIBBI_MAIL_FORWARDED keeps it from forwarding again. False when the mail is for this machine, which a ci-watch
# box always is, an agent live nowhere (restarting) too, and a name with a mailbox here, live or not: session names
# repeat across machines. herr-nilsson-* names do not (peers.sh), and one may have left a mailbox here.
forward() { # <to> <text>
  local to=$1 label target dir rc
  [ -z "${PIBBI_MAIL_FORWARDED:-}" ] && [[ $to =~ ^[a-z][a-z0-9_-]*$ && $to != ci-* ]] || return 1
  [[ $to != herr-nilsson-* && -f "$root/$to/pane" ]] && return 1
  timeout 5 herdr agent list 2>/dev/null | jq -e --arg n "$to" 'any(.result.agents[]; .name == $n)' >/dev/null && return 1
  dir=$(cd "$(dirname "$0")" && pwd)
  [[ $dir == */.pi/agent/git/* ]] && dir=${dir#*/.pi/agent/git/} || dir=github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson
  while IFS=$'\t' read -r label target; do
    timeout 5 herdr --machine "$label" agent list 2>/dev/null </dev/null |
      jq -e --arg n "$to" 'any(.result.agents[]; .name == $n)' >/dev/null || continue
    timeout 10 ssh -o BatchMode=yes -o ConnectTimeout=5 -- "$target" \
      "PIBBI_MAIL_FORWARDED=1 bash \"\$HOME/.pi/agent/git/$dir/mail.sh\" send $to \"\$(cat)\"" <<<"$2" && return 0
    rc=$?
    echo "mail.sh: $to on $label: not sent (exit $rc)" >&2
    exit "$rc"
  done < <(timeout 5 herdr machine list --json 2>/dev/null | jq -r '.[] | select(.enabled) | [.label, .target] | @tsv')
  return 1
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  claim)
    [ $# -eq 1 ] || usage
    [ -n "${HERDR_PANE_ID:-}" ] || { echo "mail.sh: HERDR_PANE_ID is not set (run inside herdr)" >&2; exit 1; }
    # A herdr agent name ([a-z][a-z0-9_-]*), or a ci-watch box (ci-<pane ID>, its upper case kept): one plain folder.
    [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ ]] || { echo "mail.sh: '$1' is not a valid mailbox name" >&2; exit 2; }
    mkdir -p "$root/$1/tmp" "$root/$1/new" "$root/$1/cur"
    printf '%s\n' "$HERDR_PANE_ID" >"$root/$1/pane"
    ;;
  send)
    [ $# -ge 2 ] || usage
    to=$1
    shift
    text="$*"
    if forward "$to" "$text"; then
      :
    elif [ -f "$root/$to/pane" ]; then
      name="$(date +%s%N).$$.$RANDOM.msg"
      printf '%s' "$text" >"$root/$to/tmp/$name" && mv "$root/$to/tmp/$name" "$root/$to/new/$name"
    else
      # A prompt typed into an open selection dialog answers it as free text; refuse instead, as `agent_blocked`.
      if herdr agent read "$to" --source visible 2>/dev/null | tail -n 15 | grep -Eq 'to navigate|Enter to select|enter to confirm'; then
        echo "agent_blocked: $to has a selection dialog open; not sent" >&2
        echo agent_blocked
        exit 3
      fi
      herdr agent prompt "$to" "$text"
    fi
    ;;
  take)
    [ $# -eq 1 ] || usage
    take "$root/$1"
    ;;
  wait)
    [ $# -eq 1 ] || [ $# -eq 2 ] || usage
    end=$((SECONDS + ${2:-0}))
    until [ -n "$(ls "$root/$1/new" 2>/dev/null)" ]; do
      [ $# -eq 2 ] && [ "$SECONDS" -ge "$end" ] && exit 0
      sleep 1
    done
    take "$root/$1"
    ;;
  stop-hook)
    cat >/dev/null
    [ -n "${HERDR_PANE_ID:-}" ] || exit 0
    all=""
    for pane in "$root"/*/pane; do
      [ -f "$pane" ] && [ "$(cat "$pane")" = "$HERDR_PANE_ID" ] || continue
      msgs=$(take "$(dirname "$pane")")
      [ -n "$msgs" ] && all="${all:+$all$'\n\n'}$msgs"
    done
    [ -n "$all" ] && jq -nc --arg r "$all" '{decision: "block", reason: $r}'
    exit 0
    ;;
  *) usage ;;
esac
