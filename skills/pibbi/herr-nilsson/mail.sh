#!/bin/bash
# Any herdr agent session's inbox: its messages land in a mail folder, never typed into its pane.
# `herdr agent prompt` types into the target's input field, so a message arriving while the user writes there
# would be sent along with their half-written text. The reader picks mail up without touching the editor: Pibbi's
# nilsson-inbox extension, a harness Stop hook (stop-hook) or a background `wait`.
#
#   mail.sh claim <name>        make <name>'s mailbox (any herdr agent name) and mark this herdr pane as its reader
#   mail.sh send <to> <text…>   deliver to <to>'s mailbox when it has one, else `herdr agent prompt <to> <text>`
#                               (exit 3, `agent_blocked`, when <to> shows an open selection dialog: never answered;
#                               exit 4: refused, see Ids and kinds and Withdrawing; exit 5: not sent, see Unread mail)
#                               <to> that is no live agent here and is one on a `herdr machine list` machine gets it
#                               there instead, from that machine's mail.sh over ssh (a failed one exits non-zero); a
#                               mailbox here keeps it here, except a herr-nilsson-* one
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
# `<id>\t<sender>\t<receiver>\t<kind>` for each id delivered. A line is written before its mail is delivered, so a quick
# answer finds it, and dropped again when delivery fails.
#
# Withdrawing. `withdraw q<n>: <reason>` takes a question back, both ways; without the id or the reason it is refused, and
# so is an id never issued and a question the sender neither asked nor passed on (a herr-nilsson may also withdraw one sent
# to him; a question with no recorded asker, anyone; another machine's forwarded mail was checked there). The
# question's items are cut out of the unread mail in the receiver's mailbox and in the sender's own (a question passed on
# may lie in either). A receiver that had not seen any of it gets nothing; any other gets the withdrawal. A later mail
# answering or passing on q<n> is refused with the reason. An item starts a line (`decided q8: …`); one sharing its line
# with another is left where it is. Also in mail-ids/: `passed`, lines as in `issued` for each later mail about a
# question (each question a batch holds), and `withdrawn`, one line `<id>\t<who>\t<reason>`.
#
# Unread mail. `decide:`, `stuck:` and `waiting:` (with or without an id) are not sent while a mailbox the sender's pane
# reads holds mail: it is printed on stdout and counts as delivered (exit 5); send again if the question still stands.
# Mail from code (MAIL_FROM_CODE=1) is not held back.
#
# Mailbox: ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail/<name>/ with `pane` (the reader's pane ID) and
# tmp/, new/, cur/: a message is written to tmp/ and renamed into new/. `take` here renames it into cur/ and removes
# it; the nilsson-inbox extension renames it in new/ from .msg to .seen while it hands it over and removes it once its
# session has received it. Only a .msg is unread: `take` and `wait` leave a .seen one to the extension.
set -uo pipefail

root="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/mail"

usage() {
  sed -n '7,16p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

take() { # take DIR: print and remove the messages in DIR/new
  local dir=$1 f base first=1
  [ -d "$dir/new" ] || return 0
  for f in $(ls "$dir/new" 2>/dev/null | grep '\.msg$' | sort); do
    base=$(basename "$f")
    mv "$dir/new/$base" "$dir/cur/$base" 2>/dev/null || continue # another reader took it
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
  local box got all=""
  for box in $mine; do
    got=$(take "$root/$box")
    [ -z "$got" ] || all="${all:+$all$'\n\n'}$got"
  done
  [ -n "$all" ] || return 0
  printf '%s\n' "$all"
  echo "mail.sh: not sent: unread mail came first; read it, then send again if the question still stands" >&2
  exit 5
}

refuse() { echo "mail.sh: not sent: $1" >&2; exit 4; }

ids="${root%/mail}/mail-ids"
# A line that starts an item of a mail: herr-nilsson batches several into one. Matched with nocasematch.
item='^(- )?((from [^:]+: *)?((urgent|incident): *)?)((decide|stuck|waiting|ask the user|decided|withdraw|instruction) [qi][0-9]+:|decided:|instruction:|user asks:|progress:)'
# The start of an item anywhere in a text.
inline='(decided|(decide|stuck|waiting|ask the user|decided|withdraw|instruction) [qi][0-9]+|instruction|user asks):'

split_items() { # split_items TEXT: set items to TEXT's items, a preamble before the first one among them
  local line
  items=()
  while IFS= read -r line || [ -n "$line" ]; do
    if [ ${#items[@]} -eq 0 ] || [[ $line =~ $item ]]; then
      items+=("$line")
    else
      items[${#items[@]} - 1]+=$'\n'"$line"
    fi
  done <<<"$1"
}

may_withdraw() { # may_withdraw ID: refuse to withdraw an id never issued, or a question the sender neither asked nor passed on
  # Ids are one counter per machine: forwarded mail was checked against the records of the machine it was sent from.
  [ -z "${PIBBI_MAIL_FORWARDED:-}" ] || return 0
  # herr-nilsson also withdraws what was sent to him; anyone what has no recorded asker.
  NAMES=$(printf '%s\n' "$from" $mine) ID=$1 NILSSON=$nilsson awk -F'\t' '
    BEGIN { split(ENVIRON["NAMES"], names, "\n"); for (i in names) if (names[i] != "") me[names[i]] }
    $1 != ENVIRON["ID"] { next }
    { known = 1 }
    ($2 in me) || (ENVIRON["NILSSON"] != "" && ($3 in me)) || (FILENAME == ARGV[1] && $2 == "") { ok = 1 }
    END { exit !known ? 3 : !ok ? 4 : 0 }' <(cat "$ids/issued" 2>/dev/null) <(cat "$ids/passed" 2>/dev/null)
  case $? in
    0) ;;
    3) refuse "no question $1 was asked here: check the id" ;;
    4) refuse "$1 is not yours to withdraw: you neither asked it nor passed it on" ;;
    *) refuse "cannot read who asked $1 in $ids" ;;
  esac
}

check_withdrawn() { # check_withdrawn TEXT BODY: refuse a withdrawal without id or reason, or of another's question, and an answer to a withdrawn one
  local part asked="" id line who reason
  split_items "$1"
  for part in "$2" "${items[@]}"; do
    [[ $part =~ $item ]] && part=${part#"${BASH_REMATCH[1]}${BASH_REMATCH[2]}"}
    if [[ $part =~ ^withdraw([[:space:]]+[qi][0-9]+|[[:space:]]*(:|$)) ]]; then
      [[ $part =~ ^withdraw\ (q[0-9]+):.*[[:alnum:]] ]] || refuse "a withdrawal names its question and says why: withdraw q<n>: <reason>"
      may_withdraw "${BASH_REMATCH[1],,}"
    elif [[ $part =~ ^(decide|stuck|waiting|ask\ the\ user|decided)\ (q[0-9]+): ]]; then
      asked+=" ${BASH_REMATCH[2]}"
    fi
  done
  # A batch of answers on one line.
  [[ $2 =~ ^decided ]] && asked+=" $(grep -oiE 'decided q[0-9]+:' <<<"$1" | grep -oiE 'q[0-9]+' | tr '\n' ' ')"
  for id in $asked; do
    line=$(grep -m1 "^${id,,}"$'\t' "$ids/withdrawn" 2>/dev/null) || continue
    IFS=$'\t' read -r _ who reason <<<"$line"
    refuse "${id,,} was withdrawn by ${who:-its sender}: $reason"
  done
}

without() { # without ID TEXT: print TEXT without its items asking question ID; status 1 when there is none to cut
  local part marker head="" kept="" cut="" n=0
  shopt -s nocasematch
  split_items "$2"
  [[ ${items[0]} =~ $item ]] && head=${BASH_REMATCH[2]}
  for part in "${items[@]}"; do
    if [[ $part =~ $item ]]; then
      marker=${BASH_REMATCH[6]}
      if [[ $marker =~ ^(decide|stuck|waiting|ask\ the\ user)\ $1:$ ]] && ! [[ ${part#*"$marker"} =~ $inline ]]; then
        cut=1
        n=$((n + 1))
        continue
      fi
    fi
    # The mail's sender and urgency stay with what is left when the item that carried them goes.
    [ -z "$kept" ] && [ -n "$cut" ] && [[ ! $part =~ ^(- )?(from|urgent|incident) ]] && part=$head$part
    kept+="${kept:+$'\n'}$part"
    cut=""
  done
  [ $n -gt 0 ] || return 1
  [[ $kept =~ ^(from\ [^:]+:)?[[:space:]]*((urgent|incident):)?[[:space:]]*$ ]] || printf '%s' "$kept"
}

cut_unread() { # cut_unread BOX ID: cut question ID out of BOX's unread mail; print how many mails held it
  local f claimed text n=0
  for f in "$root/$1/new"/*.msg; do
    [ -f "$f" ] || continue
    claimed="$root/$1/tmp/${f##*/}"
    mv "$f" "$claimed" 2>/dev/null || continue # a reader took it: seen (the inbox extension renames it to .seen)
    if text=$(without "$2" "$(cat "$claimed")"); then
      n=$((n + 1))
      [ -n "$text" ] || { rm -f "$claimed"; continue; }
      printf '%s' "$text" >"$claimed"
    fi
    mv "$claimed" "$f"
  done
  echo "$n"
}

record() { # record FILE LINE: add LINE to mail-ids/FILE, taken out again if this run ends before unrecord is disarmed
  mkdir -p "$ids"
  { flock 9 && printf '%s\n' "$2" >>"$ids/$1"; } 9>>"$ids/lock"
  recorded+=("$1" "$2")
  trap unrecord EXIT
}

unrecord() {
  local i
  for ((i = 0; i < ${#recorded[@]}; i += 2)); do
    { flock 9 && LINE=${recorded[i + 1]} awk '!done && $0 == ENVIRON["LINE"] { done = 1; next } 1' "$ids/${recorded[i]}" >"$ids/.rewrite" &&
      mv "$ids/.rewrite" "$ids/${recorded[i]}"; } 9>>"$ids/lock"
  done
}

withdraw() { # withdraw WHO TO MINE TEXT: record TEXT's withdrawals and cut their questions from unread mail; exit 0 when TO never saw them
  local part id reason box cut sent quiet=""
  split_items "$4"
  local parts=("${items[@]}")
  for part in "${parts[@]}"; do
    [[ $part =~ $item ]] || continue
    part=${part#"${BASH_REMATCH[1]}${BASH_REMATCH[2]}"}
    [[ $part =~ ^withdraw\ (q[0-9]+):[[:space:]]*(.*) ]] || continue
    id=${BASH_REMATCH[1],,} reason=${BASH_REMATCH[2]//[$'\t\n']/ }
    record withdrawn "$id"$'\t'"$1"$'\t'"$reason"
    cut=$(cut_unread "$2" "$id")
    for box in $3; do
      [ "$box" = "$2" ] || [[ $box == ci-* ]] || cut_unread "$box" "$id" >/dev/null
    done
    # TO has seen nothing of it when it asked nothing and every mail sent to it about it was still unread.
    sent=$(cat "$ids/issued" "$ids/passed" 2>/dev/null | ID=$id TO=$2 awk -F'\t' '$1 == ENVIRON["ID"] && $2 == ENVIRON["TO"] { asked = 1 }
      $1 == ENVIRON["ID"] && $3 == ENVIRON["TO"] { n++ } END { print asked ? -1 : n + 0 }')
    [ "$cut" -gt 0 ] && [ "$sent" -ge 0 ] && [ "$sent" -le "$cut" ] && [ ${#parts[@]} -eq 1 ] && quiet=$id
  done
  [ -n "$quiet" ] || return 0
  trap - EXIT
  echo "mail.sh: $quiet withdrawn: removed from $2's unread mail, so nothing was sent" >&2
  exit 0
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
    opening=$'^((from [^:\n]+: *)?((urgent|incident): *)?)(.*)$'
    asks='^(decide|stuck|waiting|ask the user):'
    nilssons='^(instruction:|decided( q[0-9]+)?:|ask the user( q[0-9]+)?:|user asks:|withdraw q[0-9]+:)'
    reason='(^|[^[:alnum:]])because[[:space:]]+.*[[:alnum:]]'
    shopt -s nocasematch
    [[ $text =~ $opening ]]
    head=${BASH_REMATCH[1]} body=${BASH_REMATCH[5]}
    mine=$(boxes)
    nilsson=$(grep -m1 '^herr-nilsson-' <<<"$mine")
    if [ -n "$nilsson" ] && [ -z "${MAIL_FROM_CODE:-}" ] && [[ ! $to =~ ^(herr-nilsson|hr-nilson|daddy)(-|$) ]] &&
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
    # The sender: the mailbox its pane reads (a ci-watch box is no one's name), else the name the mail starts with.
    from=${nilsson:-$(grep -v -m1 '^ci-' <<<"$mine")}
    [ -n "$from" ] || { [[ $head =~ ^from\ ([^:]+): ]] && from=${BASH_REMATCH[1]}; }
    check_withdrawn "$text" "$body"
    shopt -u nocasematch
    id=""
    if [ -n "$prefix" ]; then
      mkdir -p "$ids"
      n=$({ flock 9 && n=$(($(cat "$ids/last" 2>/dev/null || echo 0) + 1)) && echo "$n" >"$ids/last" && echo "$n"; } 9>>"$ids/lock")
      [ -n "$n" ] || { echo "mail.sh: not sent: cannot make an id in $ids" >&2; exit 1; }
      id=$prefix$n
      kind=${body%%:*}
      text="$head$kind $id:${body#*:}"
    fi
    shopt -s nocasematch
    recorded=()
    if [ -n "$id" ]; then
      record issued "$id"$'\t'"$from"$'\t'"$to"$'\t'"${kind,,}"
    fi
    split_items "$text"
    for part in "${items[@]}"; do
      [[ $part =~ $item ]] && part=${part#"${BASH_REMATCH[1]}${BASH_REMATCH[2]}"}
      [[ $part =~ ^(decide|stuck|waiting|ask\ the\ user)\ (q[0-9]+): ]] || continue
      [ "${BASH_REMATCH[2],,}" = "$id" ] || record passed "${BASH_REMATCH[2],,}"$'\t'"$from"$'\t'"$to"$'\t'"${BASH_REMATCH[1],,}"
    done
    withdraw "$from" "$to" "$mine" "$text"
    shopt -u nocasematch
    if forward "$to" "$text"; then
      :
    elif [ -f "$root/$to/pane" ]; then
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
    trap - EXIT
    [ -z "$id" ] || echo "$id"
    ;;
  take)
    [ $# -eq 1 ] || usage
    take "$root/$1"
    ;;
  wait)
    [ $# -eq 1 ] || [ $# -eq 2 ] || usage
    end=$((SECONDS + ${2:-0}))
    until ls "$root/$1/new" 2>/dev/null | grep -q '\.msg$'; do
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
