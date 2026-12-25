#!/bin/bash
# dispatch.sh: the dispatcher. Starts the work of the calculated order while this machine has free slots, restarts
# dead implementation sessions, adds open issues to the project board, starts the daily Priority card and runs the
# automatic retro. No LLM of its own: tingfinn runs it as a child (`--dispatch`).
#
#   dispatch.sh --notify <herr-nilsson agent> --decisions <file> --sessions <file> [--project <n>] [--interval <s>] [--once]
#   dispatch.sh --approve <n>… [--how <text>] | --list [--sessions <file>]
#   dispatch.sh --withdraw <n>… | --finish <n>
#   dispatch.sh --approve <n>… --proposal <m> [--how <text>] | --propose
#
# Run it from the repo's checkout (new tabs open there). Each round (every --interval seconds, default 300; --once runs
# one round and exits 0, 1 when herdr, forge or a board file could not be read):
#   - The sessions file is brought up to date: each implementation session gets its spec branch (`spec/<n>-…`) and PR,
#     and the PR, and every other open `spec/<n>-…` PR listed by no adopted session, goes into `owners` (an entry there
#     already stays), so the merge train still tells it once it is dropped. A PR an adopted session lists becomes the
#     session's own only when it has no other. Into `owners` goes also an open PR with no entry, listed by no adopted
#     session, that works on the session's issue: its branch's number (`<n>-…`), that issue's parent, an issue it
#     closes or that one's parent (merge-train/pr-lib.sh, one query for all such PRs; a failed one is logged). That
#     leaves the session's `pr` and `branch` alone.
#     One whose agent is gone is dropped when it is finished (its spec PR merged or closed after the latest approval, its
#     issue closed, or --finish) or its approval is withdrawn; a herdr
#     agent `grill-<slug>` in the repo's workspace (a spec session herr-nilsson started) is listed with `role: "spec"`
#     while it lives.
#   - Restarts come first: each implementation session whose agent is gone and that was not dropped is restarted under
#     the same name (its old tab, by its `tab` label, closed first; it resumes from RESUME.md), whatever the slots and
#     a pause line say: its approval still stands. It is kept and waits when it was never approved, a hold-spec line or
#     `parked` holds it, its issue cannot be read, or, with no spec PR, its issue is on-hold or has an open blocker.
#   - Then new work, all of it that has a slot: `slots.ts order` says what may start and in which order (Priority,
#     blockers, on-hold, locks, pause and hold-spec lines, the limit on unfinished specs: its rules, none here). Of that,
#     each approved issue with no session or agent spec<n>-owner (a started one: no adopted entry either) and no `spec/<n>-…` PR merged since the
#     approval starts while an agent
#     slot is free, the round's own starts counted. A spec (it has open tickets; they are never started themselves) also
#     takes a spec slot (`slots.ts claim spec`, given back when the start fails); a ticket of its own takes none.
#   - A start is a tab in the repo's workspace labelled `#<n> <short>` (the first 3 words of its title; the session's
#     `tab` is set to it), the agent spec<n>-owner in it and the kickoff prompt, all through start.sh, which checks that
#     a turn began and that the name is right; the session first reads
#     herr-nilsson's standing orders (<owner_repo>.orders.md beside the decisions file), if any, then claims its own
#     inbox, spec<n>-owner. The round's starts run side by side. A failed one is mailed to herr-nilsson and retried
#     after DISPATCH_RETRY_S (600).
#   - Nothing starts that David has not approved (below); the Priority card and the retro need no approval (the retro
#     approves its own small and urgent fixes itself). With the
#     approval record missing or unreadable nothing starts or restarts, and herr-nilsson is mailed that once.
#   - With room for a new spec and nothing approved ready to start, one proposal opens: the session of the first
#     unapproved issue of the order, spec<n>-owner, which asks David and builds only after his recorded yes
#     (proposal-card.md). Room is a free agent slot, a free spec slot, no pause line and no proposal session. It is
#     listed with `proposal: true`, holds no spec slot, and is dropped, never restarted, when it goes before the record
#     says its work started. <owner_repo>.proposal.json in the state folder keeps the next one back until an approved
#     spec is finished after it, David picks the proposed one, or --propose.
#   - A session in the decisions file's `parked` is not restarted or dropped for being gone; a merged or closed PR or
#     issue still ends an implementation session. Its issue is not started anew or listed by --list, whatever its
#     `machine`: the issue of its name (spec<n>-owner) and of its entry (same name and machine).
#   - A session's agent is gone when herdr has no agent of its name, no running process has published that name
#     (${XDG_STATE_HOME:-~/.local/state}/pibbi/sessions/<pid>.json, published.sh: herdr may have lost the name, as
#     after a reboot) and no restart mark holds it. A pi that has not published yet is not seen.
#   - A session with an unexpired ${XDG_STATE_HOME:-~/.local/state}/pibbi/restarting/<name>.json mark counts as
#     alive: it is not dropped, restarted or started again, until the mark expires or is removed.
#   - After that, the open issues (never PRs) are read in one paginated query. At most 10 a round not yet on the
#     board tingfinn shows (--project, which tingfinn passes on, else the repo's lowest-numbered open linked project;
#     none, nothing is added) are added. A failed add is logged, ends the round's adding and is retried after
#     DISPATCH_RETRY_S. No Priority is ever set. In a Gitea repo every open issue is on the Priority board: nothing is
#     added.
#   - Once a day, from the decisions file's `priority_at` (HH:MM local; unset or unreadable, 10:00) on, in a repo with
#     a Priority field (on its issues or its board; on Gitea, a label `priority:…`): the open issues without their own or an inherited Priority (the
#     parent's, or that of what they block) go to one card session, ask-priorities-<repo> in a tab `ask priorities`
#     (priority-card.md), listed in the sessions file. It needs a free agent slot and no pause line, and waits while the
#     last card session lives; none missing, no session that day. An issue's Priority is its issue field Priority, else
#     the Priority field of its item on the board; one it cannot read is logged and keeps the day open: the card goes
#     out for the others, and a later one that day for those it then reads as missing. The day and the issues are in
#     <owner_repo>.priority-card.json beside the decisions file.
#   - A session of another repo (`repo` in the sessions file) has its issue and spec PR read there and restarts in that
#     repo's checkout under ~/repos (none: mailed, retried). New work of another repo is its own dispatcher's.
#   - The automatic retro (scripts/retro-check.ts, one per machine, state in retro.json beside the decisions file): each
#     round asks it, without a model, what is due (a day's first review when agents have worked, the next when the card
#     is answered, at most five a day). `run` (also for a runaway loop) starts it in the background with a free
#     agent slot and no pause; `card` claims the card and starts ask-retro-<repo> in a tab `ask retro` (retro-card.md) on the same terms. Before that it has
#     the script measure each accepted change whose PR merged seven days ago (`measure`).
#   - Before and after each round, and every 60 s (DISPATCH_DROPPED_S) between rounds and while a round waits for its
#     session starts (not while it starts a proposal or a card), work closed as not planned is looked for (REST, the
#     closed issues of each session's GitHub repo since an hour ago or the last successful look; Gitea keeps no close
#     reason): each live implementation or
#     adopted session whose issue, or the parent of the closed one, it is gets `withdraw all:` and an `instruction:` to
#     stop, once per closing, kept in <notify>.dropped in the dispatcher's state folder. A failed send is retried, after
#     reading that one issue (REST): no longer closed as that closing left it, the mail is dropped; unreadable, it waits.
# It is the only writer of the sessions file (schema: tingfinn/README.md, The board files), rewritten whole (a temp
# file, then mv) only when it changed. It never writes the decisions file.
#
# Each start needs David's own yes, kept per issue in the approval record (scripts/approvals.ts,
# <owner_repo>.approvals.json in the state folder). An approval lasts until its work is finished or it is withdrawn.
# All run in the repo's checkout:
#   dispatch.sh --list           the approved in the order they start, the approved that wait and why, and what waits
#                                for a yes; starts nothing
#   dispatch.sh --approve <n>…   records the yes David gave, --how in his words; refused whole when a number is not an
#                                issue of the order. Never give one he did not.
#   dispatch.sh --withdraw <n>…  takes it back
#   dispatch.sh --finish <n>     ends it for work that is done without a PR
#   dispatch.sh --approve <n>… --proposal <m>   the answer to the card of proposed spec m; its own session runs it. With
#                                m among them, m's spec slot is taken and its start recorded; exit 4: m is approved but
#                                may not start yet, so ask again before building
#   dispatch.sh --propose        David asks for a proposal: the next round with room opens one
# The first round of a dispatcher records what runs then as approved (marked in <agent>.taken) and tells herr-nilsson.
#
# The repo's workspace is the one <herr-nilsson agent> runs in, else the one labelled with the repo's name (the agent
# name without `herr-nilsson-`). State (the lock, failed starts, the approval records) is in
# ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/dispatch/. Exit 2: bad arguments; exit 3: another dispatcher runs for
# the same herr-nilsson; exit 4: see --proposal. Test seams: herdr and gh (which forge runs) come from PATH; DISPATCH_RETRO names the retro script (default:
# scripts/retro-check.ts); DISPATCH_NOW is the clock, in epoch seconds.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
mail=$here/mail.sh
slots=$here/../../../scripts/slots.ts
approvals=$here/../../../scripts/approvals.ts
order_script=$here/../../../scripts/work-order.ts
retro=${DISPATCH_RETRO:-$here/../../../scripts/retro-check.ts}
retry=${DISPATCH_RETRY_S:-600}
dropped_s=${DISPATCH_DROPPED_S:-60}
[[ $dropped_s =~ ^[1-9][0-9]*$ ]] || dropped_s=60
. "$here/../merge-train/pr-lib.sh"
. "$here/published.sh"

# SIGUSR1 (tingfinn, to restart): end after this round; a merge or a start in progress is finished.
stop=0 sleeper=''
trap 'stop=1; [ -z "$sleeper" ] || kill "$sleeper" 2>/dev/null' USR1
ended() { # ended PID: a background job's own exit code; the signal above cuts a wait short, which is no failure of the job
  while kill -0 "$1" 2>/dev/null; do wait "$1"; done
  wait "$1"
}

usage() {
  sed -n '6,10p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

notify='' decisions='' sessions='' project='' interval=300 once=0 mode= how=''
targets=() own=''
while [ $# -gt 0 ]; do
  case $1 in
    --notify | --decisions | --sessions | --project | --interval)
      [ $# -ge 2 ] || usage
      case $1 in
        --notify) notify=$2 ;;
        --decisions) decisions=$2 ;;
        --sessions) sessions=$2 ;;
        --project) project=$2 ;;
        --interval) interval=$2 ;;
      esac
      shift 2
      ;;
    --once) once=1 && shift ;;
    --list | --approve | --withdraw | --finish | --propose) mode=${1#--} && shift ;;
    --proposal)
      [ $# -ge 2 ] && [[ $2 =~ ^#?([1-9][0-9]*)$ ]] || usage
      own=${BASH_REMATCH[1]}
      shift 2
      ;;
    --how)
      [ $# -ge 2 ] || usage
      how=$2
      shift 2
      ;;
    *)
      [[ $1 =~ ^#?([1-9][0-9]*)$ ]] || usage
      targets+=("${BASH_REMATCH[1]}")
      shift
      ;;
  esac
done
[ -n "$mode" ] || { [ -n "$notify" ] && [ -n "$decisions" ] && [ -n "$sessions" ]; } || usage
case $mode in
  '' | list | propose) [ ${#targets[@]} = 0 ] || usage ;;
  *) [ ${#targets[@]} -gt 0 ] || usage ;;
esac
[ -z "$own" ] || [ "$mode" = approve ] || usage
[[ $interval =~ ^[1-9][0-9]*$ ]] || usage
[[ $project =~ ^([1-9][0-9]*)?$ ]] || usage

state="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/dispatch"
mkdir -p "$state" || exit 2
if [ -z "$mode" ]; then
  exec 9>"$state/$notify.lock"
  flock -n 9 || { echo "dispatch: another dispatcher runs for $notify" >&2; exit 3; }
fi
failed=$state/$notify.failed # "<n> <epoch>" per failed start
checkout=$PWD
addfailed=$state/$notify.add-failed # "<n> <epoch>" per failed add to the project board
card=${decisions%.decisions.json}.priority-card.json # the day of the last Priority card, and its issues
card_agent=ask-priorities-${notify#herr-nilsson-}
card_tab='ask priorities'
retro_state=$(dirname "$decisions")/retro.json # one per machine
retro_agent=ask-retro-${notify#herr-nilsson-}
# An issue's Priority is its issue field named Priority, else the Priority field of its item on the board shown (the
# rule of tingfinn/internal/gh/board.go); its parent's the same way. Fragment v fetches both.
priority_fragment='fragment v on Issue{issueFieldValues(first:20){nodes{... on IssueFieldSingleSelectValue{field{... on IssueFieldSingleSelect{name}}}}} '
priority_fragment+='projectItems(first:20){pageInfo{hasNextPage} nodes{project{id} fieldValueByName(name:"Priority"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}'
# A project is never asked for one field by name, which fails on some boards: its fields are listed.
board_fields='fields(first:50){nodes{... on ProjectV2SingleSelectField{id name options{id name description}}}}'
# board($picked) on a repository: the board shown (--project, else the lowest-numbered open linked one) when it has
# the field, null when there is none or it has not, "unread" when that cannot be told. priority($b) on an issue: "set",
# "unset" or "unread".
priority_jq='def board_field: .fields.nodes[]? | select(.name == "Priority");
def board($picked):
  (if $picked != "" then .picked // "unread"
   elif (.projectsV2.nodes | type) != "array" or any(.projectsV2.nodes[]; . == null) then "unread"
   else [.projectsV2.nodes[] | select(.closed | not)][0] end)
  | if type != "object" then . elif (.fields.nodes | type) != "array" then "unread" elif any(board_field; true) then . else null end;
def item_priority($b):
  if any(.issueFieldValues.nodes[]?; .field.name == "Priority") then "set"
  elif $b == null then "unset"
  elif $b == "unread" then "unread"
  else .projectItems as $items | [$items.nodes[]? | select(.project.id == $b.id)][0] as $item
    | if $item then (if $item.fieldValueByName.name then "set" else "unset" end)
      elif ($items.nodes | type) != "array" or any($items.nodes[]; .project == null) or $items.pageInfo.hasNextPage then "unread"
      else "unset" end
  end;
def priority($b): [(., (.parent // empty)) | item_priority($b)]
  | if index("set") then "set" elif index("unread") then "unread" else "unset" end;'


read_issue() { # read_issue REPO N: issue N of REPO ("" the checkout's) as GitHub's REST gives it
  if [ -z "$1" ]; then "$forge" api "repos/{owner}/{repo}/issues/$2"
  # A named repo is read from /, as the checkout's forge need not be its forge. A Gitea repo's name has its host.
  elif [[ $1 == */*/* ]]; then (cd / && GH_REPO=$1 "$forge" api "repos/{owner}/{repo}/issues/$2")
  else (cd / && "$forge" api "repos/$1/issues/$2"); fi
}

say() { printf '%s dispatch: %s\n' "$(date -u +%FT%TZ)" "$*"; }
tell() {
  say "$*"
  "$mail" send "$notify" "from dispatcher: $*" >/dev/null 2>&1 || { say "could not mail $notify"; return 1; }
}

terms() { # terms N NAME [REPO]: what binds spec N's implementation session, REPO when it is another repo's
  local name=$2 orders=${decisions%.decisions.json}.orders.md
  printf '%s' "started by the dispatcher for $notify: ${3:+the ticket is $3#$1, and you are in that repo; }first read the standing orders in $orders if it exists (its rules bind you; read it again before you queue a merge), then run $mail claim $name, your inbox; you report to $notify with $mail send $notify 'from $name: …'; decide: is for what $notify can settle; a question gets an id (q<n>) its answer names; withdraw q<n>: <reason> takes one back, neither a yes nor a no, and keys sent to another pane never close one; a withdraw i<n>: <reason> mail takes back an instruction: do not start it, stop it if under way, mail progress: if part is done, and what it replaced does not come back; of two conflicting instructions the newest applies, else both do, and if you had done part of the old one say so in a progress: mail; a decision that is the user's you open yourself as a card (ask_user_question) in your own tab, mailing waiting: first; a step where the user types a PIN, password or login or presses Enter you open through a wizard (wizard_start) or such a card, never in a bare pane; never notify the user. Review once, with verify_gate: no review subagent per ticket or per fix. If your work ends without a PR, run $here/dispatch.sh --finish $1 in this checkout before your done: mail"
}

kickoff() { # kickoff N NAME [REPO]: the brief of an approved spec's session
  printf '/implement-spec %s — %s' "$1" "$(terms "$@")"
}

proposal_kickoff() { # proposal_kickoff N NAME: the brief of a proposed spec's session, which asks first
  printf '%s' "Proposal for spec #$1, ask first: read $here/proposal-card.md and follow it; do no work on #$1 before your yes is recorded, then build it with the skill $here/../../engineering/implement-spec/SKILL.md for spec #$1. The dispatcher is $here/dispatch.sh. You were $(terms "$@")"
}

remember_failure() { # remember_failure FILE KEY: KEY failed now
  { grep -v "^$2 " "$1" 2>/dev/null; echo "$2 $now"; } >"$1.tmp" && mv "$1.tmp" "$1"
}
recently_failed() { # recently_failed FILE: the keys that failed less than DISPATCH_RETRY_S ago
  awk -v now="$now" -v r="$retry" 'now - $2 < r {print $1}' "$1" 2>/dev/null
}

start() { # start NAME WS LABEL PROMPT WHAT [DIR]: start.sh, its tab LABEL in workspace WS; 0 on success, else mails why
  local name=$1 ws=$2 label=$3 prompt=$4 what=$5 dir=${6:-$checkout} out
  if ! out=$(bash "$here/start.sh" "$name" "$ws" "$label" "$prompt" "$dir" 2>&1); then
    tell "could not start $name $what: $out"
    return 1
  fi
  say "started $name $what"
}

free_agents() { # the machine's free agent slots; 0 when they cannot be read
  local out err=$state/${notify:-list}.slots-err
  out=$("$slots" status --json 2>"$err") && jq -er '.agent | [.total - .used, 0] | max' <<<"$out" 2>/dev/null && return
  say "could not read the slots: $(cat "$err") $out" >&2
  echo 0
}

may_start() { # a session outside the order (a card, the retro): no pause line, and a free agent slot
  local paused
  paused=$(cd "$checkout" && "$slots" pause 2>&1) || { say "could not read the pause: $paused"; return 1; }
  [ -z "$paused" ] || return 1
  [ -n "$free" ] || free=$(free_agents)
  [ "$free" -gt 0 ]
}

read_order() { # sets ordered to `slots.ts order --json` of this repo, read once a round
  local out
  [ -z "$ordered" ] || return 0
  [ "$order_failed" = 0 ] || return 1
  if out=$(cd "$checkout" && "$slots" order --json 2>"$state/${notify:-list}.order-err") && jq -e '.order' <<<"$out" >/dev/null 2>&1; then
    ordered=$out
  else
    order_failed=1
    say "could not read the order: $(cat "$state/${notify:-list}.order-err")"
    return 1
  fi
}

# Of the order, what has no session yet: no sessions entry (nor, once started, an adopted one), no live session of its name, no spec PR merged
# since its approval, and not parked: the decisions file's `parked` holds back the issue of its name (spec<n>-owner, on
# any machine) and of its entry of this repo (same name and machine), as tingfinn's parkedWork does. Each carries
# `since`, when David approved it, else null.
candidates() { # candidates SESSIONS LIVE PRS DECISIONS ENTRIES [order|waiting]: the list's items as an array
  jq -c --argjson ses "$1" --argjson live "$2" --argjson prs "$3" --argjson dec "$4" --argjson entries "$5" --arg list "${6:-order}" '
    [($ses // {}).kids // [] | .[] | select(.role == "implementation" and (.repo | not)) | .issue] as $listed
    | def session: [(.name // "" | ascii_downcase), .machine // ""];
      [($dec // {}).parked[]? | session] as $parked
    | [(($ses // {}).kids // [])[], ($dec // {}).adopted[]? | select((.repo | not) and (session | IN($parked[]))) | .issue] as $aside
    | [($dec // {}).adopted[]? | select(.repo | not) | .issue] as $adopted
    | ([$entries[] | select(.ended | not) | {key: (.issue | tostring), value: .approved}] | from_entries) as $yes
    | [.[$list][] | . as $i | $yes[$i.number | tostring] as $since
       | select($i.number | IN($listed[], $aside[]) | not)
       | select(($i.started and ($i.number | IN($adopted[]))) | not)
       | select("spec\($i.number)-owner" | IN($live[], $parked[][0]) | not)
       | select($since == null or (any($prs[]; .state == "MERGED" and (.headRefName | startswith("spec/\($i.number)-")) and (.closedAt // "9999") > $since) | not))
       | . + {since: $since}]' <<<"$ordered"
}

# What the dispatcher knows of a repo's approvals: {repo, ok, entries, holds, why}. `holds` is null when the standing
# orders cannot be read.
record_of() { # record_of [REPO]: of the checkout's repo, else of REPO
  local out held
  out=$(cd "$checkout" && "$approvals" read ${1:+--repo "$1"} 2>"$state/${notify:-list}.approvals-err")
  [ -n "$out" ] || out='{}'
  held=$(cd "$checkout" && "$order_script" holds ${1:+--repo "$1"} 2>/dev/null) || held=null
  jq -c --argjson held "${held:-null}" --arg err "$(cat "$state/${notify:-list}.approvals-err")" '{repo, ok: (.present == true and (.error | not)),
    entries: (.entries // []), holds: $held, error: (.error != null or .file == null),
    why: (if .error then "cannot read \(.file) (\(.error))" elif .file then "no approval record at \(.file)" else $err end)}' <<<"$out"
}

live_names() { # the mailboxes of the sessions whose published process lives, as a JSON array
  live_states "${XDG_STATE_HOME:-$HOME/.local/state}/pibbi" | jq -Rsc '[split("\n")[] | fromjson? | .name? | strings | select(. != "")] | unique'
}

proposal_file() { local name=${1,,}; echo "$state/${name//\//_}.proposal.json"; } # proposal_file REPO: named as its approval record

repo_now() { (cd "$checkout" && "$approvals" read) | jq -er '.repo'; }

answered() { # answered REPO: David picked from the card of spec $own, itself among the numbers: it starts now, or says why not
  local why='' item out
  item=$(jq -c --argjson n "$own" 'first(.order[] | select(.number == $n)) // empty' <<<"$ordered")
  if [ -n "$paused" ]; then
    why="the repo is $paused"
  elif [ -z "$item" ]; then
    why=$(jq -r --argjson n "$own" 'first(.waiting[] | select(.number == $n) | .reason) // "it is not in the order"' <<<"$ordered")
  elif [ "$(jq -r '.tickets' <<<"$item")" -gt 0 ] && ! out=$(cd "$checkout" && "$slots" claim spec --spec "$own" --repo "$1" 2>&1); then
    why=${out#slots: }
  fi
  if [ -n "$why" ]; then
    echo "dispatch: #$own is approved but cannot start yet: $why. Run this again before you build."
    return 4
  fi
  (cd "$checkout" && "$approvals" started "$own") || return 1
  echo "#$own starts now, in this session."
}

approve() { # approve NUMBER…: David's yes, for issues the order knows
  local paused n all='' parent repo
  paused=$(cd "$checkout" && "$slots" pause) || return 1
  read_order || { echo "dispatch: nothing approved: the order could not be read" >&2; return 1; }
  repo=$(jq -r '.repo' <<<"$ordered")
  for n; do
    if ! jq -e --argjson n "$n" 'any((.order + .waiting)[]; .number == $n)' <<<"$ordered" >/dev/null; then
      parent=$(cd "$checkout" && read_issue '' "$n" 2>/dev/null | jq -r '.parent_issue_url // empty | split("/") | last')
      if [ -n "$parent" ]; then
        echo "dispatch: nothing approved: #$n is a ticket of #$parent: approve #$parent" >&2
      else
        echo "dispatch: nothing approved: #$n is not in the order of $repo: it is closed, not ready-for-agent, or a ticket of a spec" >&2
      fi
      return 1
    fi
  done
  (cd "$checkout" && "$approvals" approve --how "${how:-given to --approve}" "$@") || return 1
  all=$(printf '%s\n' "$@" | jq -sc .)
  echo "Approved in $repo:"
  jq -r --argjson all "$all" '$all[] as $n | first((.order + .waiting)[] | select(.number == $n)) | "  #\(.number) \(.title) — \(.reason)"' <<<"$ordered"
  [ -z "$paused" ] || echo "The repo is $paused (standing orders): nothing starts while it is."
  [ -n "$own" ] || return 0
  # A pick that passes the proposed one over keeps the next proposal back, as a no does.
  [[ " $* " == *" $own "* ]] || return 0
  rm -f "$(proposal_file "$repo")"
  answered "$repo"
}

start_list() { # the approved and what waits for a yes, in the checkout's repo
  local paused repo key ses='null' dec='null' live='[]' prs out record entries order waiting
  paused=$(cd "$checkout" && "$slots" pause) || return 1
  read_order || return 1
  repo=$(jq -r '.repo' <<<"$ordered")
  if [ -z "$sessions" ]; then
    key=$(cd "$checkout" && "$forge" repo key "$repo") && [ -n "$key" ] || return 1
    sessions=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson/$key.sessions.json
  fi
  [ ! -e "$sessions" ] || ses=$(jq -c . "$sessions") || return 1
  [ -n "$decisions" ] || decisions=${sessions%.sessions.json}.decisions.json
  [ ! -e "$decisions" ] || dec=$(jq -c . "$decisions") || return 1
  out=$(herdr agent list 2>/dev/null) && live=$(jq -c '[.result.agents[] | .name // empty]' <<<"$out" 2>/dev/null) || live='[]'
  live=$(jq -c --argjson published "$(live_names)" '. + $published' <<<"$live") || return 1
  prs=$(cd "$checkout" && "$forge" pr list --state all --limit 200 --json number,headRefName,state,closedAt) || return 1
  record=$(record_of) || return 1
  if [ "$(jq -r '.error' <<<"$record")" = true ]; then
    echo "dispatch: $(jq -r '.why' <<<"$record")" >&2
    return 1
  fi
  entries=$(jq -c '.entries' <<<"$record")
  order=$(candidates "$ses" "$live" "$prs" "$dec" "$entries") || return 1
  waiting=$(candidates "$ses" "$live" "$prs" "$dec" "$entries" waiting) || return 1
  jq -rn --argjson order "$order" --argjson waiting "$waiting" --arg repo "$repo" '
    def line: "#\(.number) \(.title) (\(if .tickets > 0 then "spec, \(.tickets) open ticket\(if .tickets > 1 then "s" else "" end)" else "ticket of its own" end)) — \(.reason)";
    [$order[] | select(.since)] as $next | [$waiting[] | select(.since)] as $held | [$order[] | select(.since | not)] as $ask
    | if $next + $held + $ask == [] then "nothing is ready or approved in \($repo)" else
        (select($next != []) | "Approved, in the order the dispatcher starts them in \($repo), as agent slots (and for a spec, spec slots) are free:",
          ($next | to_entries[] | " \(.key + 1). \(.value | line)")),
        (select($held != []) | "Approved, waiting", ($held[] | "  \(line)")),
        (select($ask != []) | "Waiting for David'"'"'s yes (dispatch.sh --approve <n>… in \($repo)):", ($ask[] | "  \(line)"))
      end' || return 1
  [ -z "$paused" ] || echo "The repo is $paused (standing orders): the order lists nothing while it is."
}

if [ -n "$mode" ]; then
  ordered='' order_failed=0
  case $mode in
    list) start_list ;;
    approve) approve "${targets[@]}" ;;
    propose) repo=$(repo_now) && rm -f "$(proposal_file "$repo")" && echo "The next round with room proposes a spec of $repo." ;;
    *) (cd "$checkout" && "$approvals" "$mode" "${targets[@]}") ;;
  esac
  exit
fi

# Once per dispatcher, when the gate is taken into use: the live implementation sessions that are not parked, held or
# finished are approved, as they were running. Entries first, then the marker, so a crash between them repeats it.
take_into_use() { # take_into_use SESSIONS PRS DECISIONS; 1: not yet, `untaken` says what could not be read
  local found n repo name out held keep='' repos asking
  # A proposal session asks for its yes: it was never running approved work.
  out=$(repo_now) && asking=$(jq -r '.issue | numbers' "$(proposal_file "$out")" 2>/dev/null)
  found=$(jq -r --argjson ses "$1" --argjson dec "$3" --arg ws "$ws" --argjson asking "${asking:-null}" '
    [.result.agents[] | .name // empty] as $live
    | [($dec // {}).parked[]? | select((.machine // "") == "") | .name | ascii_downcase] as $parked
    | [(($ses // {}).kids // [])[] | select(.role == "implementation" and .issue)] as $kids
    | [$asking // empty, ($kids[] | select(.proposal and (.repo | not)) | .issue)] as $proposed
    | [($kids[] | select(.name | IN($live[])) | {n: .issue, repo: (.repo // ""), name}),
       (.result.agents[] | select(.workspace_id == $ws) | .name // empty | . as $name | capture("^spec(?<n>[1-9][0-9]*)-owner$")
        | {n: (.n | tonumber), repo: "", name: $name} | select(.n as $n | any($kids[]; .issue == $n and (.repo | not)) | not))]
    | unique_by([.repo, .n])[] | select(.repo != "" or (.n | IN($proposed[]) | not)) | select(.name | ascii_downcase | IN($parked[]) | not) | "\(.n) \(.repo)"' <<<"$agents") || return 1
  while read -r n repo; do
    [ -n "$n" ] || continue
    held=$(cd "$checkout" && "$order_script" holds ${repo:+--repo "$repo"} 2>&1) || { untaken="could not read the holds: $held"; return 1; }
    ! jq -e --argjson n "$n" 'any(.[]; .issue == $n)' <<<"$held" >/dev/null || continue
    out=$(read_issue "$repo" "$n" 2>"$state/$notify.gh-err") &&
      out=$(jq -r 'if .state == "closed" or any(.labels[]; .name == "on-hold") then "no" else "yes" end' <<<"$out" 2>/dev/null) && [ -n "$out" ] ||
      { untaken="could not read ${repo:+$repo}#$n"; return 1; }
    [ "$out" = yes ] || continue
    # another repo's PRs are not read here: its dispatcher judges a finished one.
    [ -n "$repo" ] || jq -e --arg head "spec/$n-" '[.[] | select(.headRefName | startswith($head))] | length == 0 or any(.[]; .state == "OPEN")' <<<"$2" >/dev/null || continue
    keep+="$n $repo"$'\n'
  done <<<"$found"
  repos=$({ echo; awk 'NF == 2 {print $2}' <<<"$keep"; } | sort -u)
  while read -r repo; do
    # shellcheck disable=SC2046
    out=$(cd "$checkout" && "$approvals" adopt $(awk -v r="$repo" '$1 && $2 == r {print $1}' <<<"$keep") ${repo:+--repo "$repo"} 2>&1) ||
      { untaken=$out; return 1; }
  done <<<"$repos"
  out=$(awk 'NF {print ($2 ? $2 : "") "#" $1}' <<<"$keep" | paste -sd, - | sed 's/,/, /g')
  # Kept until it is sent: this list is told once.
  printf '%s' "from now on nothing new starts in $(cd "$checkout" && "$approvals" read | jq -r .repo) without David's yes (\`$here/dispatch.sh --list\` shows what waits for one, \`--approve <n>…\` records it). Recorded as approved, as it was running: ${out:-nothing}" >"$state/$notify.taken-mail" && : >"$state/$notify.taken"
}

propose() { # in round, on its ses, live, prs, dec, records, board and recent: one proposal when there is room
  local repo file mine all item n name label out opened issue last=''
  [ "$(jq -r '.[""].ok' <<<"$records")" = true ] || return 0
  ! jq -e 'any(.kids[]; .proposal)' <<<"$board" >/dev/null || return 0
  may_start && read_order || return 0
  mine=$(record_of) || return 0
  [ "$(jq -r '.ok' <<<"$mine")" = true ] || return 0
  all=$(candidates "${ses:-null}" "$live" "$prs" "$dec" "$(jq -c '.entries' <<<"$mine")") || return 0
  ! jq -e 'any(.[]; .since)' <<<"$all" >/dev/null || return 0
  item=$(jq -c 'first(.[]) // empty' <<<"$all")
  [ -n "$item" ] || return 0
  n=$(jq -r '.number' <<<"$item")
  ! jq -e --arg n "$n" 'index([$n])' <<<"$recent" >/dev/null 2>&1 || return 0
  repo=$(jq -r '.repo' <<<"$ordered")
  file=$(proposal_file "$repo")
  if [ -e "$file" ]; then
    last=$(cat "$file" 2>/dev/null)
    out=$(jq -r 'select((.opened | type) == "string" and (.issue | type) == "number") | "\(.opened) \(.issue)"' <<<"$last" 2>/dev/null)
    [ -n "$out" ] || { say "proposing nothing: cannot read $file"; return 0; }
    read -r opened issue <<<"$out"
    jq -e --arg at "$opened" 'any(.entries[]; .started and .end == "finished" and .ended > $at)' <<<"$mine" >/dev/null || return 0
    ! jq -e --arg name "spec$issue-owner" 'index([$name])' <<<"$live" >/dev/null || return 0
  fi
  # A free spec slot, asked for and given back: the proposal holds none.
  out=$(cd "$checkout" && "$slots" claim spec --spec "$n" --repo "$repo" 2>&1) || { say "proposing nothing: ${out#slots: }"; return 0; }
  "$slots" release spec --spec "$n" --repo "$repo" || say "could not give back the spec slot of $repo#$n"
  name=spec$n-owner
  label=$(jq -r '.number as $n | ([.title | splits("\\s+") | select(. != "")][:3] | join(" ")) as $short
    | if $short == "" then "#\($n)" else "#\($n) \($short)" end' <<<"$item")
  opened=$(node -p 'new Date().toISOString()')
  jq -nc --arg at "$opened" --argjson n "$n" '{opened: $at, issue: $n, starting: true}' >"$file" || return 0
  if ! start "$name" "$ws" "$label" "$(proposal_kickoff "$n" "$name")" "to propose #$n"; then
    if [ -n "$last" ]; then printf '%s\n' "$last" >"$file"; else rm -f "$file"; fi
    remember_failure "$failed" "$n"
    return 0
  fi
  jq -nc --arg at "$opened" --argjson n "$n" '{opened: $at, issue: $n}' >"$file"
  free=$((free - 1))
  board=$(jq -c --argjson n "$n" --arg name "$name" --arg tab "$label" --argjson item "$item" '.kids += [{name: $name, role: "implementation",
    issue: $n, title: $item.title, tab: $tab, inbox: $name, state: "working", proposal: true}]' <<<"$board")
}

round() {
  local tabs prs dec ses recent marked board n name title label new repo other others dir key id states live out
  local published starts=() pids=() claimed i item candidates rc records mine taken=1 untaken='the sessions could not be read'
  agents=$(herdr agent list 2>&1) || { say "herdr agent list: $agents"; return 1; }
  # A session being restarted is alive although herdr has no agent of its name, until its mark expires.
  marked=$(cat "${XDG_STATE_HOME:-$HOME/.local/state}"/pibbi/restarting/*.json 2>/dev/null |
    jq -sc --argjson now "$now" '[.[] | select(.expires > $now * 1000) | {name}]')
  # So is one whose published process lives: herdr may list its agent without a name, as after a reboot (#682).
  published=$(live_names)
  agents=$(jq -c --argjson marked "${marked:-[]}" --argjson published "${published:-[]}" '.result.agents += $marked + [$published[] | {name: .}]' <<<"$agents") || return 1
  ws=$(jq -r --arg n "$notify" '[.result.agents[] | select(.name == $n) | .workspace_id][0] // empty' <<<"$agents") || return 1
  if [ -z "$ws" ]; then
    local wl
    wl=$(herdr workspace list 2>&1) || { say "herdr workspace list: $wl"; return 1; }
    ws=$(jq -r --arg l "${notify#herr-nilsson-}" '[.result.workspaces[]
      | select((.label | sub("^\\[[0-9]+\\]\\s*"; "") | ascii_downcase) == ($l | ascii_downcase)) | .workspace_id][0] // empty' <<<"$wl") || return 1
  fi
  [ -n "$ws" ] || { say "no herdr workspace for $notify yet"; return 0; }
  tabs=$(herdr tab list --workspace "$ws" 2>&1) || { say "herdr tab list: $tabs"; return 1; }
  prs=$("$forge" pr list --state all --limit 200 --json number,headRefName,state,closedAt 2>"$state/$notify.gh-err") || { say "forge pr list: $(cat "$state/$notify.gh-err")"; return 1; }
  dec=$(jq -c 'if .version == 1 then . else error("decisions file: schema version \(.version)") end' "$decisions" 2>&1) ||
    { [ -e "$decisions" ] && { say "$dec"; return 1; }; dec='{}'; }
  [ -n "$dec" ] || dec='{}'
  ses=$(jq -c 'if .version == 1 then . else error("sessions file: schema version \(.version)") end' "$sessions" 2>&1) ||
    { [ -e "$sessions" ] && { say "$ses"; return 1; }; ses=''; }
  recent=$(recently_failed "$failed" | jq -R . | jq -sc .)
  # The PRs of the other repos the sessions are in.
  others='{}'
  for repo in $(jq -rn --argjson ses "${ses:-null}" --argjson dec "$dec" '[($ses // {}).kids // [] | .[].repo // empty] | unique - [$dec.repo] | .[]'); do
    other=$(cd / && "$forge" pr list -R "$repo" --state all --limit 200 --json number,headRefName,state,closedAt 2>"$state/$notify.gh-err") || { say "forge pr list -R $repo: $(cat "$state/$notify.gh-err")"; return 1; }
    others=$(jq -c --arg r "$repo" --argjson p "$other" '.[$r] = $p' <<<"$others") || return 1
  done

  # The approval records: this repo's, and those of the other repos the sessions are in.
  [ -e "$state/$notify.taken" ] || take_into_use "${ses:-null}" "$prs" "$dec" || taken=0
  [ ! -e "$state/$notify.taken-mail" ] || { tell "$(cat "$state/$notify.taken-mail")" && rm -f "$state/$notify.taken-mail"; }
  mine=$(record_of) || return 1
  records=$(jq -c '{"": .} + (if .repo then {(.repo): .} else {} end)' <<<"$mine") || return 1
  for repo in $(jq -rn --argjson ses "${ses:-null}" '[($ses // {}).kids // [] | .[].repo // empty] | unique[]'); do
    other=$(record_of "$repo") || return 1
    records=$(jq -c --arg r "$repo" --argjson o "$other" '.[$r] //= $o' <<<"$records") || return 1
  done
  if [ "$taken" = 0 ]; then
    say "not taking the approvals into use yet: $untaken"
    records=$(jq -c '.[""].ok = false' <<<"$records") || return 1
    mine=$(jq -c --arg why "$untaken" '.ok = false | .why = $why' <<<"$mine") || return 1
  fi
  if [ "$(jq -r '.ok' <<<"$mine")" = true ]; then
    rm -f "$state/$notify.record-bad"
  elif [ ! -e "$state/$notify.record-bad" ]; then
    tell "starting and restarting nothing in $(jq -r '.repo // "this repo"' <<<"$mine"): $(jq -r '.why' <<<"$mine")" && : >"$state/$notify.record-bad"
  fi

  # The issues of the dead implementation sessions and of the approvals with no session: a closed one is finished, an
  # on-hold or blocked one keeps a session with no spec PR waiting.
  live=$(jq -c '[.result.agents[] | .name // empty]' <<<"$agents") || return 1
  states='{}'
  while read -r n repo name; do
    [ "$repo" != - ] || repo=''
    id=${repo:+$repo#}$n
    # Over REST: GraphQL's hourly quota is shared by every session and runs out (#688).
    if out=$(read_issue "$repo" "$n" 2>"$state/$notify.gh-err") &&
      out=$(jq -er 'if .state == "closed" then "closed"
        elif any(.labels[]; .name == "on-hold") or (.issue_dependencies_summary.blocked_by | if type == "number" then . else error("no blockers") end) > 0
        then "held" else "open" end' <<<"$out" 2>/dev/null); then
      states=$(jq -c --arg id "$id" --arg s "$out" '.[$id] = $s' <<<"$states") || return 1
    else
      say "could not read #$n$([ "$name" = - ] || echo ", not restarting $name"): $(cat "$state/$notify.gh-err") $out"
      states=$(jq -c --arg id "$id" '.[$id] = "unread"' <<<"$states") || return 1
    fi
  done < <(jq -r --argjson live "$live" --argjson records "$records" '((. // {}).kids // []) as $kids | $records[""] as $mine
    | ($kids[] | select(.role == "implementation" and .issue and (.name | IN($live[]) | not)) | "\(.issue) \(.repo // "-") \(.name)"),
      ($mine.entries[] | select(.ended | not) | .issue as $n
        | select(any($kids[]; .role == "implementation" and .issue == $n and (.repo // $mine.repo) == $mine.repo) | not) | "\($n) - -")' <<<"${ses:-null}")

  # The board as this round sees it: the kids brought up to date, and the dead ones to restart.
  board=$(jq -n -c --argjson agents "$agents" --argjson tabs "$tabs" --argjson prs "$prs" --argjson live "$live" --argjson states "$states" \
    --argjson ses "${ses:-null}" --argjson recent "$recent" --argjson others "$others" --arg ws "$ws" --argjson dec "$dec" --argjson records "$records" '
    def bare: sub("^\\[[0-9]+\\]\\s*"; "");
    # A session tab label: the one it has, else "#<n>" and the first 3 words of the title.
    def tablabel: .issue as $n | if (.tab // "" | test("^#\($n)( |$)")) then .tab
      else ([(.title // "") | splits("\\s+") | select(. != "")][:3] | join(" ")) as $short | if $short == "" then "#\($n)" else "#\($n) \($short)" end end;
    # An issue of this repo, or of another one.
    def id: if .repo then "\(.repo)#\(.issue)" else "\(.issue)" end;
    # A PR closed before the latest approval ($since) was of earlier work. One an adopted session lists counts only
    # when there is no other.
    def specpr($n; $repo; $since): [$dec.adopted[]? | select(.repo == $repo) | .pr] as $theirs
      | [(if $repo then $others[$repo] // [] else $prs end)[] | select(.headRefName | startswith("spec/\($n)-"))
        | select(.state == "OPEN" or $since == null or (.closedAt // "9999") > $since)]
      | (map(select(.number | IN($theirs[]) | not)) as $own | if $own == [] then . else $own end)
      | (map(select(.state == "OPEN")) + map(select(.state == "MERGED")) + map(select(.state == "CLOSED")))[0];
    [$agents.result.agents[] | select(.workspace_id == $ws)] as $here
    | ($tabs.result.tabs | map({key: .tab_id, value: (.label | bare)}) | from_entries) as $tab
    | (($ses // {}).kids // []) as $old
    | [$dec.parked[]? | select((.machine // "") == "") | .name | ascii_downcase] as $parked
    | [$old[]
        | if .role == "implementation" and .issue then
            .issue as $n | $records[.repo // ""] as $record
            | ([$record.entries[]? | select(.issue == $n)] | last) as $entry
            | specpr($n; .repo; $entry.approved) as $p | if $p then .branch = $p.headRefName | .pr = $p.number else . end
            | .gone = (.name | IN($live[]) | not)
            | $states[id] as $state
            | .over = (($p != null and $p.state != "OPEN") or $state == "closed")
            | .closed = (.over or ($entry.ended != null and (.name | ascii_downcase | IN($parked[]) | not)))
            | .held = ($state == "unread" or ($state == "held" and ($p | not)) or $entry == null or ($records[""].ok | not) or ($record.ok | not)
                or $record.holds == null or any($record.holds[]; .issue == $n))
            | .entry = ($entry != null and $entry.ended == null)
            # A proposal is no work until the record says it started; gone before that, it is dropped.
            | if .proposal | not then . elif .entry and $entry.started then del(.proposal) else .closed = true end
          else .gone = (.name | IN($live[]) | not) | .closed = true end
        | if .name | ascii_downcase | IN($parked[]) then .held = true
            | if .role == "implementation" and .issue then . else .closed = false end
          else . end] as $seen
    | [$seen[] | select((.gone and .closed) | not)] as $kept
    | ($kept + [$here[] | select((.name // "") | startswith("grill-")) | .name as $n
        | select([$kept[].name] | index($n) | not)
        | {name: $n, role: "spec", title: ($n | ltrimstr("grill-")), tab: ($tab[.tab_id] // ""), state: "grilling"}
        | if .tab == "" then del(.tab) else . end]) as $kids
    | {
        kids: $kids,
        # The approvals of finished work, to end.
        finish: ([$seen[] | select(.over and .entry) | {n: .issue, repo: (.repo // "")}]
          + ($records[""] as $mine | [$mine.entries[] | select(.ended | not) | . as $e | .issue as $n
              | select(any($old[]; .role == "implementation" and .issue == $n and (.repo // $mine.repo) == $mine.repo) | not)
              | specpr($n; null; $e.approved) as $p
              | select(($p != null and $p.state != "OPEN") or $states["\($n)"] == "closed") | {n: $n, repo: ""}])),
        owned: ([$seen[] | select(.role == "implementation" and .issue and (.repo | not)) | . as $k | $prs[]
            | select(.state == "OPEN" and (.headRefName | startswith("spec/\($k.issue)-")) and (.number | IN($dec.adopted[]?.pr) | not)) | {key: (.number | tostring), value: $k.name}]
          + [$seen[] | select(.pr and (.repo | not)) | {key: (.pr | tostring), value: .name}]) | from_entries,
        restart: [$kids[] | select(.gone and (.held | not) and (id | IN($recent[]) | not))
          | {kind: "restart", n: .issue, repo: (.repo // ""), name, label: tablabel,
             oldtabs: (.tab as $l | [$tab | to_entries[] | select(.value == $l and $l != null) | .key
               | select(. as $id | [$here[].tab_id] | index($id) | not)])}]
      }') || { say "could not read the board"; return 1; }

  while read -r n repo; do
    out=$(cd "$checkout" && "$approvals" finish "$n" ${repo:+--repo "$repo"} 2>&1) || say "$out"
  done < <(jq -r '.finish[] | "\(.n) \(.repo)"' <<<"$board")

  # A session's PR for one ticket is on no spec branch of its own: the open PRs nobody owns, nor an adopted session
  # lists, are matched by their issues.
  local unowned
  mapfile -t unowned < <(jq -r --argjson prs "$prs" --argjson ses "${ses:-null}" --argjson dec "$dec" '. as $b
    | select(any(.kids[]; .role == "implementation" and .issue and (.repo | not) and (.proposal | not)))
    | $prs[] | select(.state == "OPEN") | (.number | tostring) as $n
    | select(($b.owned | has($n)) or ($ses.owners // {} | has($n)) or any($dec.adopted[]?; .pr == ($n | tonumber)) | not)
    | .number, .headRefName' <<<"$board")
  if [ ${#unowned[@]} -gt 0 ]; then
    if out=$(work_issues "${unowned[@]}" 2>"$state/$notify.gh-err"); then
      board=$(jq -c --arg found "$out" '([.kids[] | select(.role == "implementation" and .issue and (.repo | not) and (.proposal | not))
          | {key: (.issue | tostring), value: .name}] | from_entries) as $by
        | .owned += ([$found | split("\n")[] | split(" ") | .[0] as $pr | first(.[1:][] | $by[.] // empty) | {key: $pr, value: .}]
          | from_entries)' <<<"$board") || return 1
    else
      say "could not look up the issues of the open PRs: $(cat "$state/$notify.gh-err")"
    fi
  fi

  # What starts this round: every dead session, then new work in the calculated order while slots are free.
  mapfile -t starts < <(jq -c '.restart[]' <<<"$board")
  free=$(free_agents)
  free=$((free - ${#starts[@]}))
  if [ "$(jq -r '.[""].ok' <<<"$records")" = true ] && [ "$free" -gt 0 ] && read_order; then
    repo=$(jq -r '.repo' <<<"$ordered")
    mine=$(record_of) || return 1 # again: what was just finished, or withdrawn since, is not started
    candidates=$(candidates "${ses:-null}" "$live" "$prs" "$dec" "$(jq -c '.entries' <<<"$mine")" |
      jq -c --argjson recent "$recent" '[.[] | select(.since and (.number | tostring | IN($recent[]) | not))]') || return 1
    while [ "$free" -gt 0 ] && read -r item; do
      n=$(jq -r '.number' <<<"$item")
      claimed=''
      if [ "$(jq -r '.tickets' <<<"$item")" -gt 0 ]; then
        out=$(cd "$checkout" && "$slots" claim spec --spec "$n" --repo "$repo" 2>&1)
        rc=$?
        if [ "$rc" != 0 ]; then
          if [ "$rc" = 3 ]; then say "${out#slots: }"; else say "could not take a spec slot for $repo#$n: $out"; fi
          continue
        fi
        claimed=$repo
      fi
      starts+=("$(jq -c --arg claimed "$claimed" '.number as $n | ([.title | splits("\\s+") | select(. != "")][:3] | join(" ")) as $short
        | {kind: "new", n: $n, repo: "", name: "spec\($n)-owner", title, claimed: $claimed, label: (if $short == "" then "#\($n)" else "#\($n) \($short)" end)}' <<<"$item")")
      free=$((free - 1))
    done < <(jq -c '.[]' <<<"$candidates")
  fi

  # The starts run side by side: a start may take minutes, and one that is slow or fails holds up no other.
  for i in "${!starts[@]}"; do
    item=${starts[$i]}
    n=$(jq -r '.n' <<<"$item") name=$(jq -r '.name' <<<"$item") repo=$(jq -r '.repo' <<<"$item") dir=$checkout
    if [ -n "$repo" ] && ! dir=$("$retro" repo-dir --checkout "$checkout" --repo "$repo"); then
      tell "could not start $name for $repo#$n: no checkout of $repo under ~/repos"
      remember_failure "$failed" "$repo#$n"
      continue
    fi
    # the dead session's old tab (its sessions entry's tab, holding no live agent) goes first;
    # raw, as its work is unfinished and `tingfinn close` would refuse
    for other in $(jq -r '.oldtabs[]?' <<<"$item"); do herdr tab close "$other" >/dev/null 2>&1; done
    start "$name" "$ws" "$(jq -r '.label' <<<"$item")" "$(kickoff "$n" "$name" "$repo")" "for ${repo:-}#$n" "$dir" 9>&- &
    pids[i]=$!
  done
  # The starts take minutes: dropped work is looked for meanwhile. Polled, as a signal cuts a `wait` short.
  local pid look=$((SECONDS + dropped_s))
  for pid in "${pids[@]}"; do
    while kill -0 "$pid" 2>/dev/null; do
      sleep 0.2
      [ "$SECONDS" -lt "$look" ] || { dropped; look=$((SECONDS + dropped_s)); }
    done
  done
  for i in "${!pids[@]}"; do
    item=${starts[$i]}
    n=$(jq -r '.n' <<<"$item") repo=$(jq -r '.repo' <<<"$item")
    if ended "${pids[$i]}"; then
      out=$(cd "$checkout" && "$approvals" started "$n" ${repo:+--repo "$repo"} 2>&1) || say "$out"
      # A restart closes tabs by `tab`, so that stays the label.
      board=$(jq -c --argjson s "$item" 'if $s.kind == "new" then .kids += [{name: $s.name, role: "implementation", issue: $s.n, title: $s.title,
          tab: $s.label, inbox: $s.name, state: "working"}] else .kids |= map(if .name == $s.name then .tab = $s.label else . end) end' <<<"$board") || return 1
    else
      remember_failure "$failed" "${repo:+$repo#}$n"
      claimed=$(jq -r '.claimed // empty' <<<"$item")
      [ -z "$claimed" ] || "$slots" release spec --spec "$n" --repo "$claimed" || say "could not give back the spec slot of $claimed#$n"
    fi
  done

  if [[ ${starts[*]} != *'"kind":"new"'* ]]; then propose; fi

  # The sessions file, rewritten whole and only when it changed.
  new=$(jq -c --argjson ses "${ses:-null}" --argjson dec "$dec" --arg repo "$(jq -r '.repo // empty' <<<"${ordered:-null}")" --arg at "$(date -u +%FT%TZ)" '
    ($ses // {version: 1, repo: ($dec.repo // $repo)}) as $s | .owned as $owned
    | $s + {version: 1, updated_at: $at, kids: [.kids[] | del(.gone, .closed, .held, .over, .entry)]}
    # Each kid PR seen goes into owners (an entry already there wins), so the train finds who to tell once the kid is dropped.
    | if $owned == {} then . else .owners = $owned + ($s.owners // {}) end' <<<"$board") || return 1
  if [ -z "$ses" ] && [ "$(jq -c '.kids' <<<"$new")" = "[]" ]; then
    return 0
  fi
  if [ "$(jq -cS 'del(.updated_at)' <<<"$new")" != "$(jq -cS 'del(.updated_at)' <<<"${ses:-null}")" ]; then
    jq . <<<"$new" >"$sessions.tmp.$$" && mv "$sessions.tmp.$$" "$sessions" || { say "could not write $sessions"; return 1; }
  fi
}

# The sweep of a Gitea repo, as below: it has no project board, and its Priority field is the labels `priority:…`.
gitea_sweep() {
  local labels issues today last asked
  card_due || return 1 # only the card uses it, and reading every issue with its parent is some three requests a ticket
  if ! labels=$("$forge" label list --limit 1000000 --json name 2>"$state/$notify.gh-err") ||
    ! issues=$("$forge" issue list --state open --limit 1000000 --json number,title,labels,parent 2>"$state/$notify.gh-err"); then
    say "could not read the open issues: $(cat "$state/$notify.gh-err")" >&2
    return 1
  fi
  # On stdin: a long list is too much for an argument.
  printf '%s\n' "$labels" "$issues" | jq -cs '
    def ranks: [.[].name | ascii_downcase | select(startswith("priority:")) | ltrimstr("priority:")];
    (.[0] | ranks) as $have | [("Urgent", "High", "Medium", "Low") | select(ascii_downcase | IN($have[])) | {name: .}] as $options
    | {board: null, field: (if $options == [] then null else {name: "Priority", $options} end),
       issues: [.[1][] | {number, title, parent: .parent.number, on: false, unread: false,
         unset: (.labels | ranks | all(IN("urgent", "high", "medium", "low") | not))}]}'
}

# {board: the project's id or null, field: the Priority field (the issue field, else the board's, then with its
# `project`) or null, issues: [every open issue, with `unset` or `unread` true for such a Priority]}
sweep() {
  local query out picked=''
  if [[ $(repo_now 2>/dev/null) == */*/* ]]; then gitea_sweep; return; fi
  [ -n "$project" ] && picked=" picked:projectV2(number:$project){id $board_fields}"
  query='query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){'
  query+='issueFields(first:50){nodes{... on IssueFieldSingleSelect{id name options{id name description}}}} '
  query+="projectsV2(first:20,orderBy:{field:NUMBER,direction:ASC}){nodes{id number closed $board_fields}}$picked "
  query+='issues(first:100,after:$endCursor,states:OPEN){pageInfo{hasNextPage endCursor} nodes{id number title '
  query+='...v parent{number ...v}}}}} '$priority_fragment
  if ! out=$("$forge" api graphql --paginate -F owner='{owner}' -F name='{repo}' -f query="$query" 2>"$state/$notify.gh-err") ||
    ! jq -ces --arg picked "$project" "$priority_jq"'
      .[0].data.repository as $r
      # The board tingfinn shows (tingfinn/internal/gh/board.go): --project, else the lowest-numbered open linked one.
      | (if $picked != "" then $r.picked.id else [$r.projectsV2.nodes[] | select(.closed | not)][0].id end) as $board
      | ($r | board($picked)) as $b
      | {board: $board,
         field: ([$r.issueFields.nodes[] | select(.name == "Priority")][0] // ([$b | objects | {project: .id} + board_field][0])),
         issues: [.[].data.repository.issues.nodes[] | priority($b) as $p | {number, id, title, parent: .parent.number,
           on: any(.projectItems.nodes[]; .project.id == $board),
           unset: ($p == "unset"), unread: ($p == "unread")}]}' <<<"$out" 2>/dev/null; then
    say "could not read the open issues: $(cat "$state/$notify.gh-err") $out" >&2
    return 1
  fi
}

add_to_board() { # add_to_board SWEEP: at most 10 of its issues missing from the project board
  local board n id out skip
  board=$(jq -r '.board // empty' <<<"$1")
  [ -n "$board" ] || return 0
  skip=$(recently_failed "$addfailed" | jq -R 'tonumber? // empty' | jq -sc .)
  while read -r n id; do
    if ! out=$("$forge" api graphql -f project="$board" -f content="$id" \
      -f query='mutation($project:ID!,$content:ID!){addProjectV2ItemById(input:{projectId:$project,contentId:$content}){item{id}}}' 2>&1); then
      say "could not add #$n to the project board: $out"
      remember_failure "$addfailed" "$n"
      return 0
    fi
    say "added #$n to the project board"
  done < <(jq -r --argjson skip "$skip" '[.issues[] | select((.on | not) and (.number | IN($skip[]) | not))][:10][] | "\(.number) \(.id)"' <<<"$1")
}

card_day() { # card_day JSON: replaces the card file
  printf '%s\n' "$1" >"$card.tmp.$$" && mv "$card.tmp.$$" "$card" || { say "could not write $card"; return 1; }
}

log_unread() { # log_unread SWEEP: logs the issues whose Priority it could not read, again only when they change
  local which
  which=$(jq -r '[.issues[] | select(.unread) | "#\(.number)"] | join(", ")' <<<"$1")
  if [ -n "$which" ] && [ "$which" != "$unread_logged" ]; then
    say "could not read the Priority of $which: the project board, or the issue's item on it, could not be read" >&2
  fi
  unread_logged=$which
}

card_due() { # card_due: 0 when today's card may be asked for now; sets the caller's today, last and asked
  local at
  [ -n "$ws" ] || return 1
  at=$(jq -r '.priority_at // empty' "$decisions" 2>/dev/null)
  [[ $at =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || at=10:00
  today=$(date -d "@$now" +%F)
  [[ $(date -d "@$now" +%H:%M) < $at ]] && return 1
  last=$(cat "$card" 2>/dev/null)
  asked='[]'
  if [ "$(jq -r '.date // empty' <<<"$last" 2>/dev/null)" = "$today" ]; then
    asked=$(jq -ce '.asked | arrays' <<<"$last" 2>/dev/null) || return 1
  fi
  ! recently_failed "$failed" | grep -qx card || return 1
  ! jq -e --arg n "$card_agent" 'any(.result.agents[]; .name == $n)' <<<"$agents" >/dev/null || return 1
}

priority_card() { # priority_card SWEEP: today's card session, once it is time and nothing holds it. A day with an unread
  # issue stays open: the card file then has `asked`, the issues already put to the user that day.
  local today last asked unread missing k values prompt inherited
  card_due || return 0
  jq -e '.field != null' <<<"$1" >/dev/null || return 0
  # One that inherits a Priority from what it blocks is not asked about; the order works that out.
  read_order || return 0 # the day stays open, so the card goes once the order can be read
  inherited=$(jq -c '.prioritized' <<<"$ordered")
  missing=$(jq -c --argjson asked "$asked" --argjson inherited "$inherited" '[.issues[]
    | select(.unset and (.number | IN($asked[], $inherited[]) | not)) | {number, id, title, parent}]' <<<"$1")
  k=$(jq 'length' <<<"$missing")
  unread=$(jq 'any(.issues[]; .unread)' <<<"$1")
  if [ "$k" = 0 ]; then
    [ "$unread" = false ] || return 0
    card_day "$(jq -nc --arg d "$today" '{date: $d}')"
    return
  fi
  may_start || return 0
  # Written before the start, so a dispatcher that dies in it cannot start a second card.
  card_day "$(jq -c --arg d "$today" --argjson issues "$missing" --argjson asked "$asked" --argjson unread "$unread" '
    {date: $d, field, issues: $issues} + if $unread then {asked: ($asked + [$issues[].number])} else {} end' <<<"$1")" || return
  values=$(jq -r '[.field.options[].name] | join(", ")' <<<"$1")
  prompt="Run $mail claim $card_agent, your inbox. Then read $here/priority-card.md and follow it: the daily Priority card, where $k open issues have no Priority: none of their own, none from a parent spec and none from work they block. The repo's Priority values: $values. The issues and the field are in $card. You report to $notify with $mail send $notify 'from $card_agent: …'. First read the standing orders in ${decisions%.decisions.json}.orders.md if it exists; its rules bind you"
  if ! start "$card_agent" "$ws" "$card_tab" "$prompt" "for the Priority card"; then
    if [ -n "$last" ]; then card_day "$last"; else rm -f "$card"; fi
    remember_failure "$failed" card
    return
  fi
  free=$((free - 1))
  list_ask "$card_agent" "$card_tab" priorities
}

list_ask() { # list_ask NAME TAB TITLE: a card session is listed at once, so its tab is never one nobody owns
  local new
  new=$(jq -n --argjson ses "$(cat "$sessions" 2>/dev/null || echo null)" --arg repo "$(jq -r '.repo // empty' "$decisions" 2>/dev/null)" \
    --arg n "$1" --arg tab "$2" --arg title "$3" --arg at "$(date -u +%FT%TZ)" '
    ($ses // {version: 1, repo: $repo}) | .updated_at = $at
    | .kids = [(.kids // [])[] | select(.name != $n)] + [{name: $n, role: "ask", tab: $tab, title: $title, inbox: $n, state: "working"}]') &&
    printf '%s\n' "$new" >"$sessions.tmp.$$" && mv "$sessions.tmp.$$" "$sessions" || say "could not write $sessions"
}

retro_step() { # retro_step RC: the automatic retro. Measuring and the check call no model; RC is the round's status
  local verdict prompt out failures=$state/$notify.retro-measure-err
  # In the background, without the lock, as the run below: a measurement may wait minutes for a setup report. Its
  # failure is said by the next round.
  if [ -s "$failures" ]; then
    say "retro measure: $(cat "$failures")"
    : >"$failures"
  fi
  (out=$("$retro" measure --state "$retro_state" 2>&1 >/dev/null) || printf '%s\n' "$out" >>"$failures") </dev/null >/dev/null 2>&1 9>&- &
  verdict=$("$retro" check --state "$retro_state" --checkout "$checkout" 2>"$state/$notify.retro-err") || { say "retro check: $(cat "$state/$notify.retro-err")"; return 0; }
  # it succeeds without the retro notes when GitHub cannot list them
  [ ! -s "$state/$notify.retro-err" ] || say "retro check: $(cat "$state/$notify.retro-err")"
  case $verdict in
    run)
      may_start || return 0
      # In the background, without the lock: the models take minutes, and the script runs one at a time.
      "$retro" run --state "$retro_state" --checkout "$checkout" --notify "$notify" </dev/null >>"$state/$notify.retro.log" 2>&1 9>&- &
      ;;
    card)
      [ "$1" = 0 ] && [ -n "$ws" ] || return 0
      ! recently_failed "$failed" | grep -qx retro || return 0
      ! jq -e --arg n "$retro_agent" 'any(.result.agents[]; .name == $n)' <<<"$agents" >/dev/null || return 0
      may_start || return 0
      prompt="Run $mail claim $retro_agent, your inbox. Then read $here/retro-card.md and follow it: the automatic retro has one suggestion for the user, in $retro_state. The retro script is $retro. You report to $notify with $mail send $notify 'from $retro_agent: …'. First read the standing orders in ${decisions%.decisions.json}.orders.md if it exists; its rules bind you"
      "$retro" opened --state "$retro_state" || return 0 # claimed before the tab: another dispatcher opens none
      if ! start "$retro_agent" "$ws" 'ask retro' "$prompt" "for the retro card"; then
        "$retro" release --state "$retro_state"
        remember_failure "$failed" retro
        return 0
      fi
      free=$((free - 1))
      list_ask "$retro_agent" 'ask retro' 'retro suggestion'
      ;;
  esac
}

dropped_file=$state/$notify.dropped # {looked: {repo: epoch}, told: [key], pending: [mail]}
# Mails each session, alive here or on another machine, whose issue or the parent of the closed one was closed as not
# planned: once per session, issue and closing; a failed send stays in `pending`.
dropped() {
  local ses dec out live own list book at repo since mail_of key to earlier still
  ses=$(jq -c . "$sessions" 2>/dev/null); dec=$(jq -c . "$decisions" 2>/dev/null)
  out=$(herdr agent list 2>/dev/null) && live=$(jq -c '[.result.agents[] | .name // empty]' <<<"$out" 2>/dev/null) || return 0
  live=$(jq -c --argjson published "$(live_names)" '. + $published' <<<"$live") || return 0
  own=$(jq -rn --argjson s "${ses:-null}" --argjson d "${dec:-null}" '$s.repo // $d.repo // empty')
  [ -n "$own" ] || own=$(repo_now) || return 0
  list=$(jq -cn --argjson s "${ses:-null}" --argjson d "${dec:-null}" --argjson live "$live" --arg own "$own" '
    [(($s.kids // [])[] | select(.role == "implementation")), ($d.adopted // [])[]]
    | map(select(.issue and (.machine or (.name | IN($live[])))) | {name, to: (.inbox // .name), issue, repo: (.repo // $own)})') || return 0
  book=$(jq -c . "$dropped_file" 2>/dev/null)
  [ -n "$book" ] || book='{}'
  earlier=$(jq -c '[(.pending // [])[].key]' <<<"$book")
  at=${DISPATCH_NOW:-$(date +%s)}
  for repo in $(jq -r '[.[].repo] | unique[]' <<<"$list"); do
    [[ $repo != */*/* ]] || continue # a Gitea repo keeps no close reason
    since=$(date -u -d "@$(jq -r --arg r "$repo" --argjson at "$at" '[.looked[$r] // $at, $at - 3600] | min' <<<"$book")" +%FT%TZ)
    out=$(cd / && "$forge" api "repos/$repo/issues?state=closed&since=$since&per_page=100" --paginate 2>"$state/$notify.dropped-err") ||
      { say "could not read the closed issues of $repo: $(cat "$state/$notify.dropped-err")"; continue; }
    book=$(jq -c --arg r "$repo" --argjson at "$at" --arg since "$since" --arg own "$own" --arg notify "$notify" --argjson list "$list" \
      --slurpfile pages <(printf '%s' "$out") '
      def ref($n): if ($r | ascii_downcase) == ($own | ascii_downcase) then "#\($n)" else "\($r)#\($n)" end;
      [$pages[][] | select((.pull_request | not) and .state_reason == "not_planned" and .closed_at >= $since)] as $items
      | .looked[$r] = $at
      | reduce ($list[] | select(.repo == $r) as $k | $items[] as $i
          | select($i.number == $k.issue or (($i.parent_issue_url // "") | ascii_downcase | endswith("/repos/\($r)/issues/\($k.issue)" | ascii_downcase)))
          | ref($i.number) as $what
          | {key: "\($k.name) \($r)#\($i.number) \($i.closed_at)", name: $k.name, to: $k.to, repo: $r, issue: $i.number, closed_at: $i.closed_at,
             text: ("from dispatcher: urgent: withdraw all: \($what) was closed as not planned\ninstruction: stop all work on \($what), because it was closed as not planned: run no further step of it, stop its subagents and background jobs, leave its branch and PR as they are, and mail \($notify) done: \($what) dropped: <what had already run on a live system, else nothing>"
               + (if $i.number == $k.issue then "" else ". Then go on with the rest of \(ref($k.issue)), and of the questions this withdrew ask again only those about that rest" end))}) as $m
        (.; if any((.told // [])[]; . == $m.key) or any((.pending // [])[]; .key == $m.key) then . else .pending += [$m] end)' <<<"$book") || return 0
  done
  while IFS= read -r mail_of; do
    still=''
    key=$(jq -r '.key' <<<"$mail_of") to=$(jq -r '.to' <<<"$mail_of")
    # A mail from an earlier look: its issue may have been reopened since.
    if jq -e --arg k "$key" 'index($k)' <<<"$earlier" >/dev/null; then
      out=$(read_issue "$(jq -r '.repo' <<<"$mail_of")" "$(jq -r '.issue' <<<"$mail_of")" 2>"$state/$notify.dropped-err") &&
        still=$(jq -er --arg at "$(jq -r '.closed_at' <<<"$mail_of")" \
          'if .state then .state == "closed" and .state_reason == "not_planned" and .closed_at == $at else empty end' <<<"$out" 2>>"$state/$notify.dropped-err")
      # jq -e exits 1 on false, which is an answer: only no answer at all leaves it pending.
      case $still in
        true) ;;
        false) book=$(jq -c --arg k "$key" '.pending |= map(select(.key != $k))' <<<"$book"); continue ;;
        *) say "could not read the issue of $to's stop mail, not sent yet: $(cat "$state/$notify.dropped-err")"; continue ;;
      esac
    fi
    if MAIL_FROM_CODE=1 "$mail" send "$to" "$(jq -r '.text' <<<"$mail_of")" </dev/null >/dev/null 2>&1; then
      book=$(jq -c --arg k "$key" '.told += [$k] | .pending |= map(select(.key != $k))' <<<"$book")
    else
      say "could not mail $to that its work is dropped"
    fi
  done < <(jq -c --argjson list "$list" '(.pending // [])[] | select(.name as $n | any($list[]; .name == $n))' <<<"$book")
  [ "$book" = "$(jq -c . "$dropped_file" 2>/dev/null)" ] ||
    { printf '%s\n' "$book" >"$dropped_file.tmp.$$" && mv "$dropped_file.tmp.$$" "$dropped_file"; } || say "could not write $dropped_file"
}

unread_logged='' # what log_unread last logged
cycle() { # one round, then the board and the card, which the round never depends on; dropped work before and after
  local rc swept
  agents='' ws='' free='' ordered='' order_failed=0 now=${DISPATCH_NOW:-$(date +%s)}
  dropped
  round
  rc=$?
  dropped
  if swept=$(sweep); then
    log_unread "$swept"
    add_to_board "$swept"
    [ "$rc" != 0 ] || priority_card "$swept"
  fi
  retro_step "$rc"
  return "$rc"
}

if [ "$once" = 1 ]; then
  cycle
  exit
fi
while :; do
  cycle
  next=$((SECONDS + interval))
  while :; do
    [ "$stop" = 1 ] && exit 0
    left=$((next - SECONDS))
    [ "$left" -gt 0 ] || break
    sleep "$((left < dropped_s ? left : dropped_s))" & sleeper=$!
    wait "$sleeper"
    [ "$stop" = 1 ] && exit 0
    sleeper=''
    [ "$SECONDS" -ge "$next" ] || dropped
  done
done
