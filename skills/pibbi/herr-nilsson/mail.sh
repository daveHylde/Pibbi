#!/bin/bash
# Any herdr agent session's inbox: its messages land in a mail folder, never typed into its pane.
# `herdr agent prompt` types into the target's input field, so a message arriving while the user writes there
# would be sent along with their half-written text. The reader picks mail up without touching the editor: Pibbi's
# nilsson-inbox extension, a harness Stop hook (stop-hook) or a background `wait`.
#
#   mail.sh claim <name>        make <name>'s mailbox (any herdr agent name) and mark this herdr pane as its reader
#   mail.sh send <to> <text…>   deliver to <to>'s mailbox when it has one, else `herdr agent prompt <to> <text>`
#                               (exit 3, `agent_blocked`, when <to> shows an open selection dialog: never answered;
#                               exit 4: refused, see Ids and kinds; exit 5: not sent, see Unread mail)
#   mail.sh take <name>         print and remove <name>'s waiting messages, oldest first, a blank line between
#   mail.sh wait <name> [secs]  block until <name> has mail, then take it; after secs without mail exit 0, silent
#   mail.sh stop-hook           Stop hook: block the stop with the mail of every mailbox this pane reads as the reason
#
# Ids and kinds. A mail's kind is its first words, after any `from <name>: ` and `urgent: ` or `incident: `.
# `decide:`, `stuck:`, `waiting:` and `ask the user:` get a question id (q<n>), `instruction:` an instruction id (i<n>),
# from one counter per machine: the receiver reads `decide q17: …` and the sender gets `q17` on stdout. A mail naming an
# id (`decided q17:`, `ask the user q17:`, `waiting q17:`, `withdraw q17:`) is sent as written. An instruction without
# `because <reason>` is refused. From a herr-nilsson (his pane reads a herr-nilsson-<repo> mailbox) to a session, only
# `instruction:`, `decided`, `ask the user`, `user asks:` and `withdraw q<n>:` are sent; mail from code
# (MAIL_FROM_CODE=1), to a herr-nilsson or to his own pane is not held to these.
# Ids: ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail-ids/ with `last` (the counter), `lock` and `issued`, one line
# `<id>\t<sender>\t<receiver>\t<kind>` for each id delivered.
#
# Unread mail. `decide:`, `stuck:` and `waiting:` (with or without an id) are not sent while a mailbox the sender's pane
# reads holds mail: it is printed on stdout and counts as delivered (exit 5); send again if the question still stands.
# Mail from code (MAIL_FROM_CODE=1) is not held back.
#
# Mailbox: ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail/<name>/ with `pane` (the reader's pane ID) and
# tmp/, new/, cur/: a message is written to tmp/ and renamed into new/. `take` here renames it into cur/ and removes
# it; the nilsson-inbox extension removes it from new/ once its session has received it. While the extension hands a
# message over, it holds it as new/<name>.held-<its pid>: `take` leaves that one, unless the process is gone.
set -uo pipefail

root="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/mail"

usage() {
  sed -n '7,13p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

take() { # take DIR: print and remove the messages in DIR/new
  local dir=$1 f base first=1
  [ -d "$dir/new" ] || return 0
  for f in $(ls "$dir/new" 2>/dev/null | sort); do
    base=${f%.held-*}
    [ "$base" = "$f" ] || ! kill -0 "${f##*.held-}" 2>/dev/null || continue # the inbox extension is handing it over
    mv "$dir/new/$f" "$dir/cur/$base" 2>/dev/null || continue # another reader took it
    [ $first = 1 ] || printf '\n\n'
    first=0
    cat "$dir/cur/$base"
    rm -f "$dir/cur/$base"
  done
  [ $first = 1 ] || printf '\n'
}

boxes() { # print the names of the mailboxes this pane reads
  local pane
  [ -n "${HERDR_PANE_ID:-}" ] || return 0
  for pane in "$root"/*/pane; do
    [ -f "$pane" ] && [ "$(cat "$pane")" = "$HERDR_PANE_ID" ] && basename "$(dirname "$pane")"
  done
}

unread_first() { # a question waits for its sender's unread mail: print that mail instead of sending, exit 5
  local box got all="" left=""
  for box in $mine; do
    got=$(take "$root/$box")
    [ -z "$got" ] || all="${all:+$all$'\n\n'}$got"
    [ -z "$(ls "$root/$box/new" 2>/dev/null)" ] || left="more mail is on its way with your next tool result or message; "
  done
  [ -n "$all$left" ] || return 0
  [ -z "$all" ] || printf '%s\n' "$all"
  echo "mail.sh: not sent: unread mail came first; ${left}read it, then send again if the question still stands" >&2
  exit 5
}

refuse() { echo "mail.sh: not sent: $1" >&2; exit 4; }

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
    opening=$'^((from [^:\n]+: *)?((urgent|incident): *)?)(.*)$'
    asks='^(decide|stuck|waiting|ask the user):'
    nilssons='^(instruction:|decided( q[0-9]+)?:|ask the user( q[0-9]+)?:|user asks:|withdraw q[0-9]+:)'
    reason='(^|[^[:alnum:]])because[[:space:]]+.*[[:alnum:]]'
    shopt -s nocasematch
    [[ $text =~ $opening ]]
    head=${BASH_REMATCH[1]} body=${BASH_REMATCH[5]}
    mine=$(boxes)
    nilsson=$(grep -m1 '^herr-nilsson-' <<<"$mine")
    if [ -n "$nilsson" ] && [ -z "${MAIL_FROM_CODE:-}" ] && [[ ! $to =~ ^herr-nilsson(-|$) ]] &&
      ! grep -qxF "$to" <<<"$mine" && [[ ! $body =~ $nilssons ]]; then
      refuse "from herr-nilsson to a session go only instruction: <what>, because <reason> | decided q<n>: … | ask the user: … | user asks: … | withdraw q<n>: <reason> (each may start urgent: or incident:)"
    fi
    [[ -n ${MAIL_FROM_CODE:-} || ! $body =~ ^(decide|stuck|waiting)(\ q[0-9]+)?: ]] || unread_first
    prefix=""
    if [[ $body =~ $asks ]]; then
      prefix=q
    elif [[ $body =~ ^instruction: ]]; then
      [[ $body =~ $reason ]] || refuse "an instruction carries its reason: instruction: <what>, because <reason>"
      prefix=i
    fi
    shopt -u nocasematch
    id=""
    if [ -n "$prefix" ]; then
      ids="${root%/mail}/mail-ids"
      mkdir -p "$ids"
      n=$({ flock 9 && n=$(($(cat "$ids/last" 2>/dev/null || echo 0) + 1)) && echo "$n" >"$ids/last" && echo "$n"; } 9>>"$ids/lock")
      [ -n "$n" ] || { echo "mail.sh: not sent: cannot make an id in $ids" >&2; exit 1; }
      id=$prefix$n
      kind=${body%%:*}
      text="$head$kind $id:${body#*:}"
    fi
    if [ -f "$root/$to/pane" ]; then
      name="$(date +%s%N).$$.$RANDOM.msg"
      printf '%s' "$text" >"$root/$to/tmp/$name" && mv "$root/$to/tmp/$name" "$root/$to/new/$name" || exit 1
    else
      # A prompt typed into an open selection dialog answers it as free text; refuse instead, as `agent_blocked`.
      if herdr agent read "$to" --source visible 2>/dev/null | tail -n 15 | grep -Eq 'to navigate|Enter to select|enter to confirm'; then
        echo "agent_blocked: $to has a selection dialog open; not sent" >&2
        echo agent_blocked
        exit 3
      fi
      herdr agent prompt "$to" "$text" || exit $?
    fi
    if [ -n "$id" ]; then
      # The sender: the mailbox its pane reads (a ci-watch box is no one's name), else the name the mail starts with.
      from=${nilsson:-$(grep -v -m1 '^ci-' <<<"$mine")}
      [ -n "$from" ] || { [[ $head =~ ^[Ff]rom\ ([^:]+): ]] && from=${BASH_REMATCH[1]}; }
      printf '%s\t%s\t%s\t%s\n' "$id" "$from" "$to" "${kind,,}" >>"$ids/issued"
      echo "$id"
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
    all=""
    for box in $(boxes); do
      msgs=$(take "$root/$box")
      [ -n "$msgs" ] && all="${all:+$all$'\n\n'}$msgs"
    done
    [ -n "$all" ] && jq -nc --arg r "$all" '{decision: "block", reason: $r}'
    exit 0
    ;;
  *) usage ;;
esac
