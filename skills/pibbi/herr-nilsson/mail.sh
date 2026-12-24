#!/bin/bash
# Any herdr agent session's inbox: its messages land in a mail folder, never typed into its pane.
# `herdr agent prompt` types into the target's input field, so a message arriving while the user writes there
# would be sent along with their half-written text. The reader picks mail up without touching the editor: Pibbi's
# nilsson-inbox extension, a harness Stop hook (stop-hook) or a background `wait`.
#
#   mail.sh claim <name>        make <name>'s mailbox (any herdr agent name) and mark this herdr pane as its reader
#   mail.sh send <to> <text…>   deliver to <to>'s mailbox when it has one, else `herdr agent prompt <to> <text>`
#                               (exit 3, `agent_blocked`, when <to> shows an open selection dialog: never answered;
#                               exit 4: refused, see Ids and kinds and Withdrawing; exit 5: not sent, see Unread mail;
#                               exit 6: not sent, its mailbox is dead and no live agent has its name, see Dead mailboxes)
#                               <to> that is no live agent here and is one on a `herdr machine list` machine gets it
#                               there instead, from that machine's mail.sh over ssh (a failed one exits non-zero); a
#                               mailbox here keeps it here, except a herr-nilsson-* one and a dead one
#   mail.sh take <name>         print <name>'s waiting messages, oldest first, a blank line between; they are then read
#   mail.sh wait <name> [secs]  block until <name> has mail, then take it; after secs without mail exit 0, silent
#   mail.sh stop-hook           Stop hook: block the stop with the mail of every mailbox this pane reads as the reason
#
# Dead mailboxes. A mailbox is dead when `herdr pane get` answers that its pane is gone; a `pane` file reading
# `restarting <pane>`, and a herdr that cannot be asked, leave it alive; a ci-* box is never dead. A dead one counts as
# none: <to> live in another pane here is prompted, one live on another machine gets the mail there, and else nothing is
# sent (exit 6). A session's mail sent past one (not a herr-nilsson-*, whose names are unique) ends with a line saying
# where it went: it may have reached a namesake. Forwarded mail follows the same on the machine it reaches.
#
# Ids and kinds. A mail's kind is its first words, after any `from <name>: ` and `urgent: ` or `incident: `.
# `decide:`, `stuck:`, `waiting:` and `ask the user:` get a question id (q<n>), `instruction:` an instruction id (i<n>),
# from one counter per machine: the receiver reads `decide q17: …` and the sender gets `q17` on stdout. A mail naming an
# id (`decided q17:`, `ask the user q17:`, `waiting q17:`, `withdraw q17:`, `instruction i17:`) is sent as written. An instruction without
# `because <reason>` is refused, also one that already names its id. herr-nilsson batches several items into one mail,
# each starting a line: each gets its own id (printed one per line, in order) and needs its own reason, and one without
# refuses the whole mail. From a herr-nilsson (his pane reads a herr-nilsson-<repo> mailbox) to a session, only
# `instruction:`, `decided`, `ask the user`, `user asks:`, `withdraw q<n>:` and `withdraw i<n>:` are sent, and an item of any other kind
# refuses the whole mail; mail from code (MAIL_FROM_CODE=1), to a herr-nilsson or to his own pane is not held to these.
# Mail crosses machines, so their counters are apart: without `last`, a counter starts at a multiple of 1000 (100000 to
# 999000) hashed from /etc/machine-id and the hostname (q417001), so two machines' ids differ in practice, not by proof.
# Ids: ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail-ids/ with `last` (the counter), `lock` and `issued`, one line
# `<id>\t<sender>\t<receiver>\t<kind>` for each id delivered. A line is written before its mail is delivered, so a quick
# answer finds it, and dropped again when delivery fails.
#
# Withdrawing. `withdraw q<n>: <reason>` takes a question back, both ways; `withdraw i<n>: <reason>` takes an instruction
# back, its sender only. Without the id or the reason it is refused, and so is an id never issued, a question the sender
# neither asked nor passed on (a herr-nilsson may also withdraw one sent to him) and an instruction the sender neither sent
# nor passed on; either with no recorded sender, anyone; another machine's forwarded mail was checked there. The items with
# the id are cut out of the unread mail in the receiver's mailbox and in the sender's own (a question passed on may lie in
# either), once the withdrawal is delivered: one that fails cuts nothing. A receiver that had not seen any of it gets
# nothing; any other gets the withdrawal. A later mail answering or passing on q<n>, or resending i<n>, is refused with the
# reason. An item starts a line (`decided q8: …`); one sharing its line with another is left where it is.
#
# `withdraw all: <reason>`, from code alone (MAIL_FROM_CODE=1, or forwarded), takes back every question open with the
# receiver at once: each it asked or was sent as `ask the user` that no `decided q<n>:` has answered since, recorded and
# cut from unread mail as above. The mail itself is always delivered. An answer the user gives on a card passes no mail,
# so it is not seen here.
#
# Also in mail-ids/: `passed`, lines as in `issued` for each later mail that passes an id on (each one a batch holds; an
# answer has the kind `decided`), and `withdrawn`, one line `<id>\t<who>\t<reason>`.
#
# Unread mail. A mail with a `decide:`, `stuck:` or `waiting:` item (with or without an id) is not sent while a mailbox
# the sender's pane reads holds mail (exit 5). That mail stays unread, so output that is cut off loses none: the last
# line names the `take` to run. Send again if the question still stands.
# Mail from code (MAIL_FROM_CODE=1) is not held back.
#
# Mailbox: ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/mail/<name>/ with `pane` (the reader's pane ID) and
# tmp/, new/, cur/, read/: a message is written to tmp/ and renamed into new/. `take` here renames it into cur/ and,
# once printed, into read/, which keeps the newest 200; the nilsson-inbox extension renames it in new/ from .msg to .seen while it hands it over and removes it once its
# session has received it. Only a .msg is unread: `take` and `wait` leave a .seen one to the extension.
set -uo pipefail

root="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/mail"

usage() {
  sed -n '7,17p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

has_mail() { compgen -G "$root/$1/new/*.msg" >/dev/null; } # has_mail NAME (no pipe: under pipefail a long listing cut short reads as empty)

take() { # take DIR: print the messages in DIR/new and move them to DIR/read; one that cannot be printed stays unread
  local dir=$1 f base first=1
  [ -d "$dir/new" ] || return 0
  trap '' PIPE # a reader that closes early fails the print below instead of ending this script halfway
  for f in $(ls "$dir/new" 2>/dev/null | grep '\.msg$' | sort); do
    base=$(basename "$f")
    mv "$dir/new/$base" "$dir/cur/$base" 2>/dev/null || continue # another reader took it
    if ! { { [ $first = 1 ] || printf '\n\n'; } && cat "$dir/cur/$base"; } 2>/dev/null; then
      mv "$dir/cur/$base" "$dir/new/$base"
      echo "mail.sh: could not print all mail; the rest is still unread" >&2
      return 1
    fi
    first=0
    { mkdir -p "$dir/read" && mv "$dir/cur/$base" "$dir/read/$base"; } 2>/dev/null ||
      echo "mail.sh: cannot keep a printed mail in $dir/read; it is in $dir/cur/$base" >&2
  done
  [ $first = 0 ] || return 0
  printf '\n'
  ls "$dir/read" 2>/dev/null | sort | head -n -200 | while IFS= read -r base; do rm -f "${dir:?}/read/${base:?}"; done
}

boxes() { # print the names of the mailboxes this pane reads
  local pane
  [ -n "${HERDR_PANE_ID:-}" ] || return 0
  for pane in "$root"/*/pane; do
    [ -f "$pane" ] && [ "$(cat "$pane")" = "$HERDR_PANE_ID" ] && basename "$(dirname "$pane")"
  done
}

unread_first() { # a question waits for its sender's unread mail: say how to read it instead of sending, exit 5
  local box takes=""
  for box in $mine; do
    has_mail "$box" && takes+="${takes:+; }$0 take $box"
  done
  [ -n "$takes" ] || return 0
  # ready-gate.sh reads what follows the last colon and space.
  echo "mail.sh: not sent: unread mail came first; run this alone and read all it prints, then send again if the question still stands: $takes" >&2
  exit 5
}

refuse() { echo "mail.sh: not sent: $1" >&2; exit 4; }

ids="${root%/mail}/mail-ids"
# A line that starts an item of a mail: herr-nilsson batches several into one. Matched with nocasematch.
item='^(- )?((from [^:]+: *)?((urgent|incident): *)?)((decide|stuck|waiting|ask the user|decided|withdraw|instruction) [qi][0-9]+:|withdraw all:|(decide|stuck|waiting|ask the user|decided|instruction|user asks|progress):)'
# The start of an item anywhere in a text.
inline='(decided|(decide|stuck|waiting|ask the user|decided|withdraw|instruction) [qi][0-9]+|withdraw all|instruction|user asks):'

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

counter_start() { # this machine's counter before its first id
  local hash
  read -r hash _ < <({ cat /etc/machine-id 2>/dev/null; uname -n; } | cksum)
  echo $(((hash % 900 + 100) * 1000))
}

may_withdraw() { # may_withdraw ID: refuse to withdraw an id never issued, or one the sender neither sent nor passed on
  # Forwarded mail was checked against the records of the machine it was sent from, whose ids are not this one's.
  [ -z "${PIBBI_MAIL_FORWARDED:-}" ] || return 0
  # herr-nilsson also withdraws a question sent to him; anyone what has no recorded sender.
  NAMES=$(printf '%s\n' "$from" $mine) ID=$1 NILSSON=$nilsson awk -F'\t' '
    BEGIN { split(ENVIRON["NAMES"], names, "\n"); for (i in names) if (names[i] != "") me[names[i]] }
    $1 != ENVIRON["ID"] || $4 == "decided" { next }
    { known = 1 }
    ($2 in me) || (ENVIRON["NILSSON"] != "" && ($3 in me) && $1 ~ /^q/) || (FILENAME == ARGV[1] && $2 == "") { ok = 1 }
    END { exit !known ? 3 : !ok ? 4 : 0 }' <(cat "$ids/issued" 2>/dev/null) <(cat "$ids/passed" 2>/dev/null)
  case $? in
    0) ;;
    3) [[ $1 == i* ]] && refuse "no instruction $1 was sent from here: check the id"
      refuse "no question $1 was asked here: check the id" ;;
    4) [[ $1 == i* ]] && refuse "$1 is not yours to withdraw: you neither sent it nor passed it on"
      refuse "$1 is not yours to withdraw: you neither asked it nor passed it on" ;;
    *) refuse "cannot read who sent $1 in $ids" ;;
  esac
}

check_withdrawn() { # check_withdrawn TEXT BODY: refuse a withdrawal without id or reason, or of another's id, and an answer to or resend of a withdrawn one
  local part asked="" id line who reason
  split_items "$1"
  for part in "$2" "${items[@]}"; do
    [[ $part =~ $item ]] && part=${part#"${BASH_REMATCH[1]}${BASH_REMATCH[2]}"}
    if [[ $part =~ ^withdraw[[:space:]]+all[[:space:]]*(:|$) ]]; then
      [ -n "${MAIL_FROM_CODE:-}${PIBBI_MAIL_FORWARDED:-}" ] || refuse "only code withdraws all: name the question, withdraw q<n>: <reason>"
      [[ $part =~ ^withdraw\ all:.*[[:alnum:]] ]] || refuse "a withdrawal of all says why: withdraw all: <reason>"
    elif [[ $part =~ ^withdraw([[:space:]]+[qi][0-9]+|[[:space:]]*(:|$)) ]]; then
      [[ $part =~ ^withdraw\ ([qi][0-9]+):.*[[:alnum:]] ]] || refuse "a withdrawal names what it takes back and says why: withdraw q<n>: <reason> or withdraw i<n>: <reason>"
      may_withdraw "${BASH_REMATCH[1],,}"
    elif [[ $part =~ ^(decide|stuck|waiting|ask\ the\ user|decided|instruction)\ ([qi][0-9]+): ]]; then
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

without() { # without ID TEXT: print TEXT without its items asking question ID or giving instruction ID; status 1 when there is none to cut
  local part marker head="" kept="" cut="" n=0
  shopt -s nocasematch
  split_items "$2"
  [[ ${items[0]} =~ $item ]] && head=${BASH_REMATCH[2]}
  for part in "${items[@]}"; do
    if [[ $part =~ $item ]]; then
      marker=${BASH_REMATCH[6]}
      if [[ $marker =~ ^(decide|stuck|waiting|ask\ the\ user|instruction)\ $1:$ ]] && ! [[ ${part#*"$marker"} =~ $inline ]]; then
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

cut_file() { # cut_file FILE ID: cut ID's items out of the unread mail FILE; status 0 when it held it
  local f=$1 claimed="${1%/new/*}/tmp/${1##*/}" text rc=1
  [ -f "$f" ] || return 1
  mv "$f" "$claimed" 2>/dev/null || return 1 # a reader took it: seen (the inbox extension renames it to .seen)
  if text=$(without "$2" "$(cat "$claimed")"); then
    rc=0
    [ -n "$text" ] || { rm -f "$claimed"; return 0; }
    printf '%s' "$text" >"$claimed"
  fi
  mv "$claimed" "$f"
  return $rc
}

cuts=() # "<id><tab><file>": the unread mail to cut once the withdrawal is delivered

cut_later() { # cut_later BOX ID: cut ID's items, once delivered, out of the mail unread in BOX now
  local f
  for f in "$root/$1/new"/*.msg; do
    [ ! -f "$f" ] || cuts+=("$2"$'\t'"$f")
  done
}

cut_now() { # the delivery succeeded
  local c
  shopt -s nocasematch
  for c in "${cuts[@]}"; do cut_file "${c#*$'\t'}" "${c%%$'\t'*}"; done
  shopt -u nocasematch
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

open_with() { # open_with NAME: the questions NAME asked, or was sent as `ask the user`, neither answered nor withdrawn
  local id
  for id in $(cat "$ids/issued" "$ids/passed" 2>/dev/null | NAME=$1 awk -F'\t' '
    $1 !~ /^q/ { next }
    $4 == "decided" { answered[$1] = 1; next }
    { delete answered[$1] } # asked again: open again
    ($2 == ENVIRON["NAME"] || ($3 == ENVIRON["NAME"] && $4 == "ask the user")) && !($1 in mine) { mine[$1]; order[++n] = $1 }
    END { for (i = 1; i <= n; i++) if (!(order[i] in answered)) print order[i] }'); do
    grep -q "^$id"$'\t' "$ids/withdrawn" 2>/dev/null || echo "$id"
  done
}

parties() { # parties ID TO MINE: the mailboxes question ID may lie in
  { printf '%s\n' "$2" $3; cat "$ids/issued" "$ids/passed" 2>/dev/null | ID=$1 awk -F'\t' '$1 == ENVIRON["ID"] { print $2; print $3 }'; } | sort -u
}

withdraw() { # withdraw WHO TO MINE TEXT: record TEXT's withdrawals and note what to cut; exit 0 when TO never saw them
  local part id reason box f held sent quiet=""
  split_items "$4"
  local parts=("${items[@]}")
  for part in "${parts[@]}"; do
    [[ $part =~ $item ]] || continue
    part=${part#"${BASH_REMATCH[1]}${BASH_REMATCH[2]}"}
    if [[ $part =~ ^withdraw\ all:[[:space:]]*(.*) ]]; then
      reason=${BASH_REMATCH[1]%$'\n(mail.sh: this went to '*}
      reason=${reason//[$'\t\n']/ }
      for id in $(open_with "$2"); do
        record withdrawn "$id"$'\t'"$1"$'\t'"$reason"
        for box in $(parties "$id" "$2" "$3"); do
          [[ $box == ci-* ]] || cut_later "$box" "$id"
        done
      done
      continue
    fi
    [[ $part =~ ^withdraw\ ([qi][0-9]+):[[:space:]]*(.*) ]] || continue
    id=${BASH_REMATCH[1],,} reason=${BASH_REMATCH[2]%$'\n(mail.sh: this went to '*} # not the sender's: `past`, added on the way here
    reason=${reason//[$'\t\n']/ }
    record withdrawn "$id"$'\t'"$1"$'\t'"$reason"
    # TO has seen nothing of it when it sent none of it and every mail sent to it about it is still unread.
    sent=$(cat "$ids/issued" "$ids/passed" 2>/dev/null | ID=$id TO=$2 awk -F'\t' '$1 == ENVIRON["ID"] && $2 == ENVIRON["TO"] && $4 != "decided" { asked = 1 }
      $1 == ENVIRON["ID"] && $3 == ENVIRON["TO"] { n++ } END { print asked ? -1 : n + 0 }')
    held=0
    for f in "$root/$2/new"/*.msg; do
      [ -f "$f" ] && without "$id" "$(cat "$f")" >/dev/null && held=$((held + 1))
    done
    if [ "$held" -gt 0 ] && [ "$sent" -ge 0 ] && [ "$sent" -le "$held" ] && [ ${#parts[@]} -eq 1 ]; then
      # Nothing is to be delivered, so it is cut at once; a reader that took one meanwhile has seen it after all.
      held=0
      for f in "$root/$2/new"/*.msg; do
        cut_file "$f" "$id" && held=$((held + 1))
      done
      [ "$sent" -gt "$held" ] || quiet=$id
    fi
    for box in $2 $3; do
      [[ $box == ci-* && $box != "$2" ]] || cut_later "$box" "$id"
    done
  done
  [ -n "$quiet" ] || return 0
  trap - EXIT
  cut_now
  echo "mail.sh: $quiet withdrawn: removed from $2's unread mail, so nothing was sent" >&2
  exit 0
}

live_here() { timeout 5 herdr agent list 2>/dev/null | jq -e --arg n "$1" 'any(.result.agents[]; .name == $n)' >/dev/null; }

gone="" # the gone pane of the receiver's mailbox, when that is dead
find_gone() { # <to>
  local pane answer
  [[ $1 != ci-* ]] && pane=$(cat "$root/$1/pane" 2>/dev/null) && [[ $pane != "restarting "* ]] || return 0
  answer=$(timeout 5 herdr pane get "$pane" 2>&1)
  [ "$(jq -r '.error.code?' <<<"$answer" 2>/dev/null)" = pane_not_found ] && timeout 5 herdr agent list >/dev/null 2>&1 &&
    gone=$pane
}

past() { # past MACHINE: the line a session's mail ends with when it passed a dead mailbox here on its way to MACHINE
  [ -z "$gone" ] || [[ $to == herr-nilsson-* ]] ||
    printf '\n(mail.sh: this went to %s; a mailbox of that name, its pane gone, was left on %s)' "$1" "$(uname -n)"
}

# <to> that lives on another enabled machine and not here: that machine's own mail.sh delivers it, the installed one,
# and PIBBI_MAIL_FORWARDED keeps it from forwarding again. False when the mail is for this machine, which a ci-watch
# box always is, an agent live nowhere too, and a name with a mailbox here that is not dead: session names repeat across
# machines. herr-nilsson-* names do not (peers.sh), and one may have left a mailbox here.
forward() { # <to> <text>
  local to=$1 label target dir rc
  [ -z "${PIBBI_MAIL_FORWARDED:-}" ] && [[ $to =~ ^[a-z][a-z0-9_-]*$ && $to != ci-* ]] || return 1
  [[ $to != herr-nilsson-* && -z $gone && -f "$root/$to/pane" ]] && return 1
  live_here "$to" && return 1
  dir=$(cd "$(dirname "$0")" && pwd)
  [[ $dir == */.pi/agent/git/* ]] && dir=${dir#*/.pi/agent/git/} || dir=github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson
  while IFS=$'\t' read -r label target; do
    timeout 5 herdr --machine "$label" agent list 2>/dev/null </dev/null |
      jq -e --arg n "$to" 'any(.result.agents[]; .name == $n)' >/dev/null || continue
    timeout 10 ssh -o BatchMode=yes -o ConnectTimeout=5 -- "$target" \
      "PIBBI_MAIL_FORWARDED=1 bash \"\$HOME/.pi/agent/git/$dir/mail.sh\" send $to \"\$(cat)\"" <<<"$2$(past "$label")" && return 0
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
    nilssons='^(instruction:|decided( q[0-9]+)?:|ask the user( q[0-9]+)?:|user asks:|withdraw [qi][0-9]+:)'
    reason='(^|[^[:alnum:]])because[[:space:]]+.*[[:alnum:]]'
    shopt -s nocasematch
    [[ $text =~ $opening ]]
    head=${BASH_REMATCH[1]} body=${BASH_REMATCH[5]}
    mine=$(boxes)
    nilsson=$(grep -m1 '^herr-nilsson-' <<<"$mine")
    limited=""
    if [ -n "$nilsson" ] && [ -z "${MAIL_FROM_CODE:-}" ] && [[ ! $to =~ ^(herr-nilsson|hr-nilson|daddy)(-|$) ]] &&
      ! grep -qxF "$to" <<<"$mine"; then
      limited=1
    fi
    kinds_only="from herr-nilsson to a session go only instruction: <what>, because <reason> | decided q<n>: … | ask the user: … | user asks: … | withdraw q<n>: <reason> | withdraw i<n>: <reason> (each may start urgent: or incident:)"
    [[ -z $limited || $body =~ $nilssons ]] || refuse "$kinds_only"
    # Every item, the first and each later one that starts a line: what it is, and whether it gets an id.
    split_items "$text"
    heads=() prefixes=() held="" unreasoned=""
    for i in "${!items[@]}"; do
      part=${items[i]}
      [[ $part =~ $item ]] || continue
      heads[i]=${BASH_REMATCH[1]}${BASH_REMATCH[2]}
      part=${part#"${heads[i]}"}
      [[ -z $limited || $part =~ $nilssons ]] || refuse "$kinds_only"
      [[ ! $part =~ ^(decide|stuck|waiting)(\ q[0-9]+)?: ]] || held=1
      if [[ $part =~ $asks ]]; then
        prefixes[i]=q
      elif [[ $part =~ ^instruction(\ i[0-9]+)?: ]]; then
        [ -n "${BASH_REMATCH[1]}" ] || prefixes[i]=i
        [[ $part =~ $reason ]] || unreasoned=1
      fi
    done
    [[ -n ${MAIL_FROM_CODE:-} || -z $held ]] || unread_first
    [ -z "$unreasoned" ] || refuse "an instruction carries its reason: instruction: <what>, because <reason>"
    # The sender: the mailbox its pane reads (a ci-watch box is no one's name), else the name the mail starts with.
    from=${nilsson:-$(grep -v -m1 '^ci-' <<<"$mine")}
    [ -n "$from" ] || { [[ $head =~ ^from\ ([^:]+): ]] && from=${BASH_REMATCH[1]}; }
    check_withdrawn "$text" "$body"
    shopt -u nocasematch
    made=() kinds=()
    if [ ${#prefixes[@]} -gt 0 ]; then
      mkdir -p "$ids"
      n=$({ flock 9 && n=$(cat "$ids/last" 2>/dev/null || counter_start) && echo $((n + ${#prefixes[@]})) >"$ids/last" && echo "$n"; } 9>>"$ids/lock")
      [ -n "$n" ] || { echo "mail.sh: not sent: cannot make an id in $ids" >&2; exit 1; }
      for i in "${!prefixes[@]}"; do
        id=${prefixes[i]}$((++n))
        part=${items[i]#"${heads[i]}"}
        made+=("$id")
        kinds+=("${part%%:*}")
        items[i]="${heads[i]}${part%%:*} $id:${part#*:}"
      done
      printf -v text '%s\n' "${items[@]}"
      text=${text%$'\n'}
    fi
    shopt -s nocasematch
    recorded=()
    for i in "${!made[@]}"; do
      record issued "${made[i]}"$'\t'"$from"$'\t'"$to"$'\t'"${kinds[i],,}"
    done
    split_items "$text"
    for part in "${items[@]}"; do
      [[ $part =~ $item ]] && part=${part#"${BASH_REMATCH[1]}${BASH_REMATCH[2]}"}
      [[ $part =~ ^(decide|stuck|waiting|ask\ the\ user|instruction)\ ([qi][0-9]+): ]] || continue
      [[ " ${made[*]} " == *" ${BASH_REMATCH[2],,} "* ]] || record passed "${BASH_REMATCH[2],,}"$'\t'"$from"$'\t'"$to"$'\t'"${BASH_REMATCH[1],,}"
    done
    # The answers, a batch on one line among them: an answered question is no longer open.
    answered=""
    for part in "${items[@]}"; do
      [[ $part =~ $item ]] && part=${part#"${BASH_REMATCH[1]}${BASH_REMATCH[2]}"}
      [[ $part =~ ^decided\ (q[0-9]+): ]] && answered+="${BASH_REMATCH[1]}"$'\n'
    done
    [[ $body =~ ^decided ]] && answered+=$(grep -oiE 'decided q[0-9]+:' <<<"$text" | grep -oiE 'q[0-9]+')
    for id in $(sort -u <<<"${answered,,}"); do record passed "$id"$'\t'"$from"$'\t'"$to"$'\t'decided; done
    withdraw "$from" "$to" "$mine" "$text"
    shopt -u nocasematch
    find_gone "$to"
    if forward "$to" "$text"; then
      :
    elif [ -z "$gone" ] && [ -f "$root/$to/pane" ]; then
      name="$(date +%s%N).$$.$RANDOM.msg"
      printf '%s' "$text" >"$root/$to/tmp/$name" && mv "$root/$to/tmp/$name" "$root/$to/new/$name" || exit 1
    else
      if [ -n "$gone" ] && ! live_here "$to"; then
        echo "mail.sh: not sent: the pane $gone of $to's mailbox is gone, and no live agent called $to was found" >&2
        exit 6
      fi
      # A prompt typed into an open selection dialog answers it as free text; refuse instead, as `agent_blocked`.
      if herdr agent read "$to" --source visible 2>/dev/null | tail -n 15 | grep -Eq 'to navigate|Enter to select|enter to confirm'; then
        echo "agent_blocked: $to has a selection dialog open; not sent" >&2
        echo agent_blocked
        exit 3
      fi
      herdr agent prompt "$to" "$text$(past "$(uname -n)")" || exit $?
    fi
    trap - EXIT
    cut_now
    [ ${#made[@]} -eq 0 ] || printf '%s\n' "${made[@]}"
    ;;
  take)
    [ $# -eq 1 ] || usage
    take "$root/$1"
    ;;
  wait)
    [ $# -eq 1 ] || [ $# -eq 2 ] || usage
    end=$((SECONDS + ${2:-0}))
    until has_mail "$1"; do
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
