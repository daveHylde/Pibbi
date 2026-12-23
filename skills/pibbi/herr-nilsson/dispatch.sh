#!/bin/bash
# dispatch.sh: the dispatcher. Starts the work of the calculated order while this machine has free slots, restarts
# dead implementation sessions, adds open issues to the project board, starts the daily Priority card and runs the
# automatic retro. No LLM of its own: tingfinn runs it as a child (`--dispatch`).
#
#   dispatch.sh --notify <herr-nilsson agent> --decisions <file> --sessions <file> [--project <n>] [--interval <s>] [--once]
#   dispatch.sh --list | --approve [--sessions <file>]
#
# Run it from the repo's checkout (new tabs open there). Each round (every --interval seconds, default 300; --once runs
# one round and exits 0, 1 when herdr, gh or a board file could not be read):
#   - The sessions file is brought up to date: each implementation session gets its spec branch (`spec/<n>-…`) and PR,
#     and the PR, and every other open `spec/<n>-…` PR listed by no adopted session, goes into `owners` (an entry there
#     already stays), so the merge train still tells it once it is dropped. So does an open PR with no entry, listed by
#     no adopted session, that works on the session's issue: its branch's number (`<n>-…`), that issue's parent, an issue
#     it closes or that one's parent (merge-train/pr-lib.sh, one query for all such PRs; a failed one is logged). That
#     leaves the session's `pr` and `branch` alone.
#     One whose agent is gone is dropped when its PR merged or closed or, with no spec PR, its issue is closed; a herdr
#     agent `grill-<slug>` in the repo's workspace (a spec session herr-nilsson started) is listed with `role: "spec"`
#     while it lives.
#   - Restarts come first: each implementation session whose agent is gone and that was not dropped is restarted under
#     the same name (its old tab, by its `tab` label, closed first; it resumes from RESUME.md), whatever the slots,
#     pause or approval say: its work has started. One with no spec PR whose issue is labelled on-hold, or cannot be
#     read, is kept and waits.
#   - Then new work, all of it that has a slot: `slots.ts order` says what may start and in which order (Priority,
#     blockers, on-hold, locks, pause and hold-spec lines, the limit on unfinished specs: its rules, none here). Of that,
#     each unstarted issue with no session, no agent spec<n>-owner and no merged `spec/<n>-…` PR starts while an agent
#     slot is free, the round's own starts counted. A spec (it has open tickets; they are never started themselves) also
#     takes a spec slot (`slots.ts claim spec`, given back when the start fails); a ticket of its own takes none.
#   - A start is a tab in the repo's workspace labelled `#<n> <short>` (the first 3 words of its title; the session's
#     `tab` is set to it), the agent spec<n>-owner in it and the kickoff prompt, all through start.sh, which checks that
#     a turn began and that the name is right; the session first reads
#     herr-nilsson's standing orders (<owner_repo>.orders.md beside the decisions file), if any, then claims its own
#     inbox, spec<n>-owner. The round's starts run side by side. A failed one is mailed to herr-nilsson and retried
#     after DISPATCH_RETRY_S (600).
#   - Nothing new starts from the order until David has approved the repo's start list (below); herr-nilsson is mailed
#     that once. The Priority card and the retro need no approval.
#   - A session in the decisions file's `parked` is not restarted or dropped for being gone; a merged or closed PR or
#     issue still ends an implementation session. Its issue is not started anew or listed by --list, whatever its
#     `machine`: the issue of its name (spec<n>-owner) and of its entry (same name and machine).
#   - A session with an unexpired ${XDG_STATE_HOME:-~/.local/state}/pibbi/restarting/<name>.json mark counts as
#     alive: it is not dropped, restarted or started again, until the mark expires or is removed.
#   - After that, the open issues (never PRs) are read in one paginated query. At most 10 a round not yet on the
#     board tingfinn shows (--project, which tingfinn passes on, else the repo's lowest-numbered open linked project;
#     none, nothing is added) are added. A failed add is logged, ends the round's adding and is retried after
#     DISPATCH_RETRY_S. No Priority is ever set.
#   - Once a day, from the decisions file's `priority_at` (HH:MM local; unset or unreadable, 10:00) on, in a repo with
#     a Priority field (on its issues or its board): the open issues without their own or an inherited Priority (the
#     parent's, or that of what they block) go to one card session, ask-priorities-<repo> in a tab `ask priorities`
#     (priority-card.md), listed in the sessions file. It needs a free agent slot and no pause line, and waits while the
#     last card session lives; none missing, no session that day. An issue's Priority is its issue field Priority, else
#     the Priority field of its item on the board; one it cannot read is logged and keeps the day open: the card goes
#     out for the others, and a later one that day for those it then reads as missing. The day and the issues are in
#     <owner_repo>.priority-card.json beside the decisions file.
#   - A session of another repo (`repo` in the sessions file) has its issue and spec PR read there and restarts in that
#     repo's checkout under ~/repos (none: mailed, retried). New work of another repo is its own dispatcher's.
#   - The automatic retro (scripts/retro-check.ts, state in <owner_repo>.retro.json beside the decisions file): each
#     round asks it, without a model, what is due (new friction or an open retro note). `run` starts it in the background with a free agent slot and no
#     pause; `card` starts ask-retro-<repo> in a tab `ask retro` (retro-card.md) on the same terms. Before that it has
#     the script measure each accepted change whose PR merged seven days ago (`measure`).
# It is the only writer of the sessions file (schema: tingfinn/README.md, The board files), rewritten whole (a temp
# file, then mv) only when it changed. It never writes the decisions file.
#
# The start list and its approval, both run in the repo's checkout:
#   dispatch.sh --list      prints what would start now, in order, with the reason for each place; starts nothing
#   dispatch.sh --approve   prints it and records David's approval of the repo, kept in <owner_repo>.start-approved
#                           in the state folder with the list he approved; deleting that file takes it back
# Only David decides to approve. Both exit 1 when the list cannot be read, --approve also under a pause line.
#
# The repo's workspace is the one <herr-nilsson agent> runs in, else the one labelled with the repo's name (the agent
# name without `herr-nilsson-`). State (the lock, failed starts, approvals) is in
# ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/dispatch/. Exit 2: bad arguments; exit 3: another dispatcher runs for
# the same herr-nilsson. Test seams: herdr and gh come from PATH; DISPATCH_RETRO names the retro script (default:
# scripts/retro-check.ts); DISPATCH_NOW is the clock, in epoch seconds.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
mail=$here/mail.sh
slots=$here/../../../scripts/slots.ts
retro=${DISPATCH_RETRO:-$here/../../../scripts/retro-check.ts}
retry=${DISPATCH_RETRY_S:-600}
. "$here/../merge-train/pr-lib.sh"

# SIGUSR1 (tingfinn, to restart): end after this round; a merge or a start in progress is finished.
stop=0 sleeper=''
trap 'stop=1; [ -z "$sleeper" ] || kill "$sleeper" 2>/dev/null' USR1
ended() { # ended PID: a background job's own exit code; the signal above cuts a wait short, which is no failure of the job
  while kill -0 "$1" 2>/dev/null; do wait "$1"; done
  wait "$1"
}

usage() {
  sed -n '6,7p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

notify='' decisions='' sessions='' project='' interval=300 once=0 mode=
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
    --list | --approve) mode=${1#--} && shift ;;
    *) usage ;;
  esac
done
[ -n "$mode" ] || { [ -n "$notify" ] && [ -n "$decisions" ] && [ -n "$sessions" ]; } || usage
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
retro_state=${decisions%.decisions.json}.retro.json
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


say() { printf '%s dispatch: %s\n' "$(date -u +%FT%TZ)" "$*"; }
tell() {
  say "$*"
  "$mail" send "$notify" "from dispatcher: $*" >/dev/null 2>&1 || { say "could not mail $notify"; return 1; }
}

kickoff() { # kickoff N NAME [REPO]: the brief of spec N's implementation session, REPO when it is another repo's
  local name=$2 orders=${decisions%.decisions.json}.orders.md
  printf '%s' "/implement-spec $1 — started by the dispatcher for $notify: ${3:+the ticket is $3#$1, and you are in that repo; }first read the standing orders in $orders if it exists (its rules bind you; read it again before you queue a merge), then run $mail claim $name, your inbox; you report to $notify with $mail send $notify 'from $name: …'; decide: is for what $notify can settle; a question gets an id (q<n>) its answer names; withdraw q<n>: <reason> takes one back, neither a yes nor a no, and keys sent to another pane never close one; of two conflicting instructions the newest applies, else both do, and if you had done part of the old one say so in a progress: mail; a decision that is the user's you open yourself as a card (ask_user_question) in your own tab, mailing waiting: first; never notify the user. Review once, with verify_gate: no review subagent per ticket or per fix"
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

# Of the order, what has no session yet: unstarted, not listed, no live agent of its name, no merged spec PR, and not
# parked: the decisions file's `parked` holds back the issue of its name (spec<n>-owner, on any machine) and of its
# entry of this repo (same name and machine), as tingfinn's parkedWork does.
candidates() { # candidates SESSIONS LIVE PRS DECISIONS: the order's items the dispatcher would start, as an array
  jq -c --argjson ses "$1" --argjson live "$2" --argjson prs "$3" --argjson dec "$4" '
    [($ses // {}).kids // [] | .[] | select(.role == "implementation" and (.repo | not)) | .issue] as $listed
    | def session: [(.name // "" | ascii_downcase), .machine // ""];
      [($dec // {}).parked[]? | session] as $parked
    | [(($ses // {}).kids // [])[], ($dec // {}).adopted[]? | select((.repo | not) and (session | IN($parked[]))) | .issue] as $aside
    | [.order[] | select(.started | not) | . as $i
       | select($i.number | IN($listed[], $aside[]) | not)
       | select("spec\($i.number)-owner" | IN($live[], $parked[][0]) | not)
       | select(any($prs[]; .state == "MERGED" and (.headRefName | startswith("spec/\($i.number)-"))) | not)]' <<<"$ordered"
}

approval_file() { printf '%s/%s.start-approved' "$state" "${1/\//_}"; } # approval_file OWNER/REPO

start_list() { # start_list list|approve: the start list of the checkout's repo, and David's approval of it
  local paused repo ses='null' dec='null' live='[]' prs out file text
  paused=$(cd "$checkout" && "$slots" pause) || return 1
  read_order || return 1
  repo=$(jq -r '.repo' <<<"$ordered")
  [ -n "$sessions" ] || sessions=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson/${repo/\//_}.sessions.json
  [ ! -e "$sessions" ] || ses=$(jq -c . "$sessions") || return 1
  [ -n "$decisions" ] || decisions=${sessions%.sessions.json}.decisions.json
  [ ! -e "$decisions" ] || dec=$(jq -c . "$decisions") || return 1
  out=$(herdr agent list 2>/dev/null) && live=$(jq -c '[.result.agents[] | .name // empty]' <<<"$out" 2>/dev/null) || live='[]'
  prs=$(cd "$checkout" && gh pr list --state all --limit 200 --json number,headRefName,state) || return 1
  text=$(candidates "$ses" "$live" "$prs" "$dec" | jq -r --arg repo "$repo" '
    if length == 0 then "nothing is ready to start in \($repo)"
    else "What the dispatcher would start in \($repo), in this order, as agent slots (and for a spec, spec slots) are free:",
      (to_entries[] | .value as $i
       | " \(.key + 1). #\($i.number) \($i.title) (\(if $i.tickets > 0 then "spec, \($i.tickets) open ticket\(if $i.tickets > 1 then "s" else "" end)"
         else "ticket of its own" end)) — \($i.reason)")
    end') || return 1
  printf '%s\n' "$text"
  [ -z "$paused" ] || echo "The repo is $paused (standing orders): the order lists nothing while it is."
  file=$(approval_file "$repo")
  if [ "$1" = list ]; then
    if [ -e "$file" ]; then echo "$(head -n 1 "$file"), kept in $file"; else echo "Not approved. Approve with: $here/dispatch.sh --approve"; fi
    return 0
  fi
  if [ -n "$paused" ]; then
    echo "dispatch: not approved: remove the pause line to see the list first" >&2
    return 1
  fi
  printf 'Approved %s\n%s\n' "$(date -u +%FT%TZ)" "$text" >"$file" || return 1
  echo "Approved: the dispatcher starts work in $repo from its next round. To take it back, delete $file"
}

if [ -n "$mode" ]; then
  ordered='' order_failed=0
  start_list "$mode"
  exit
fi

round() {
  local tabs prs dec ses recent marked board n name title label new repo other others dir key id states live out
  local starts=() pids=() claimed i item candidates rc
  agents=$(herdr agent list 2>&1) || { say "herdr agent list: $agents"; return 1; }
  # A session being restarted is alive although herdr has no agent of its name, until its mark expires.
  marked=$(cat "${XDG_STATE_HOME:-$HOME/.local/state}"/pibbi/restarting/*.json 2>/dev/null |
    jq -sc --argjson now "$now" '[.[] | select(.expires > $now * 1000) | {name}]')
  agents=$(jq -c --argjson marked "${marked:-[]}" '.result.agents += $marked' <<<"$agents") || return 1
  ws=$(jq -r --arg n "$notify" '[.result.agents[] | select(.name == $n) | .workspace_id][0] // empty' <<<"$agents") || return 1
  if [ -z "$ws" ]; then
    local wl
    wl=$(herdr workspace list 2>&1) || { say "herdr workspace list: $wl"; return 1; }
    ws=$(jq -r --arg l "${notify#herr-nilsson-}" '[.result.workspaces[]
      | select((.label | sub("^\\[[0-9]+\\]\\s*"; "") | ascii_downcase) == ($l | ascii_downcase)) | .workspace_id][0] // empty' <<<"$wl") || return 1
  fi
  [ -n "$ws" ] || { say "no herdr workspace for $notify yet"; return 0; }
  tabs=$(herdr tab list --workspace "$ws" 2>&1) || { say "herdr tab list: $tabs"; return 1; }
  prs=$(gh pr list --state all --limit 200 --json number,headRefName,state 2>"$state/$notify.gh-err") || { say "gh pr list: $(cat "$state/$notify.gh-err")"; return 1; }
  dec=$(jq -c 'if .version == 1 then . else error("decisions file: schema version \(.version)") end' "$decisions" 2>&1) ||
    { [ -e "$decisions" ] && { say "$dec"; return 1; }; dec='{}'; }
  [ -n "$dec" ] || dec='{}'
  ses=$(jq -c 'if .version == 1 then . else error("sessions file: schema version \(.version)") end' "$sessions" 2>&1) ||
    { [ -e "$sessions" ] && { say "$ses"; return 1; }; ses=''; }
  recent=$(recently_failed "$failed" | jq -R . | jq -sc .)
  # The PRs of the other repos the sessions are in.
  others='{}'
  for repo in $(jq -rn --argjson ses "${ses:-null}" --argjson dec "$dec" '[($ses // {}).kids // [] | .[].repo // empty] | unique - [$dec.repo] | .[]'); do
    other=$(gh pr list -R "$repo" --state all --limit 200 --json number,headRefName,state 2>"$state/$notify.gh-err") || { say "gh pr list -R $repo: $(cat "$state/$notify.gh-err")"; return 1; }
    others=$(jq -c --arg r "$repo" --argjson p "$other" '.[$r] = $p' <<<"$others") || return 1
  done

  # The issues of the dead implementation sessions: a closed one ends its session, an on-hold one keeps it waiting.
  live=$(jq -c '[.result.agents[] | .name // empty]' <<<"$agents") || return 1
  states='{}'
  while read -r n repo name; do
    [ "$repo" != - ] || repo=''
    id=${repo:+$repo#}$n
    if out=$(gh issue view "$n" ${repo:+-R "$repo"} --json state,labels 2>"$state/$notify.gh-err") &&
      out=$(jq -er 'if .state == "CLOSED" then "closed" elif any(.labels[]; .name == "on-hold") then "held" else "open" end' <<<"$out" 2>/dev/null); then
      states=$(jq -c --arg id "$id" --arg s "$out" '.[$id] = $s' <<<"$states") || return 1
    else
      say "could not read #$n, not restarting $name: $(cat "$state/$notify.gh-err") $out"
      states=$(jq -c --arg id "$id" '.[$id] = "unread"' <<<"$states") || return 1
    fi
  done < <(jq -r --argjson live "$live" '(. // {}).kids // [] | .[] | select(.role == "implementation" and .issue and (.name | IN($live[]) | not))
      | "\(.issue) \(.repo // "-") \(.name)"' <<<"${ses:-null}")

  # The board as this round sees it: the kids brought up to date, and the dead ones to restart.
  board=$(jq -n -c --argjson agents "$agents" --argjson tabs "$tabs" --argjson prs "$prs" --argjson live "$live" --argjson states "$states" \
    --argjson ses "${ses:-null}" --argjson recent "$recent" --argjson others "$others" --arg ws "$ws" --argjson dec "$dec" '
    def bare: sub("^\\[[0-9]+\\]\\s*"; "");
    # A session tab label: the one it has, else "#<n>" and the first 3 words of the title.
    def tablabel: .issue as $n | if (.tab // "" | test("^#\($n)( |$)")) then .tab
      else ([(.title // "") | splits("\\s+") | select(. != "")][:3] | join(" ")) as $short | if $short == "" then "#\($n)" else "#\($n) \($short)" end end;
    # An issue of this repo, or of another one.
    def id: if .repo then "\(.repo)#\(.issue)" else "\(.issue)" end;
    def specpr($n; $repo): [(if $repo then $others[$repo] // [] else $prs end)[] | select(.headRefName | startswith("spec/\($n)-"))]
      | (map(select(.state == "OPEN")) + map(select(.state == "MERGED")) + map(select(.state == "CLOSED")))[0];
    [$agents.result.agents[] | select(.workspace_id == $ws)] as $here
    | ($tabs.result.tabs | map({key: .tab_id, value: (.label | bare)}) | from_entries) as $tab
    | (($ses // {}).kids // []) as $old
    | [$dec.parked[]? | select((.machine // "") == "") | .name | ascii_downcase] as $parked
    | [$old[]
        | if .role == "implementation" and .issue then
            specpr(.issue; .repo) as $p | if $p then .branch = $p.headRefName | .pr = $p.number else . end
            | .gone = (.name | IN($live[]) | not)
            | $states[id] as $state
            | .closed = (if $p then $p.state != "OPEN" else $state == "closed" end)
            | .held = ($state == "unread" or ($state == "held" and ($p | not)))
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
        owned: ([$seen[] | select(.role == "implementation" and .issue and (.repo | not)) | . as $k | $prs[]
            | select(.state == "OPEN" and (.headRefName | startswith("spec/\($k.issue)-")) and (.number | IN($dec.adopted[]?.pr) | not)) | {key: (.number | tostring), value: $k.name}]
          + [$seen[] | select(.pr and (.repo | not)) | {key: (.pr | tostring), value: .name}]) | from_entries,
        restart: [$kids[] | select(.gone and (.held | not) and (id | IN($recent[]) | not))
          | {kind: "restart", n: .issue, repo: (.repo // ""), name, label: tablabel,
             oldtabs: (.tab as $l | [$tab | to_entries[] | select(.value == $l and $l != null) | .key
               | select(. as $id | [$here[].tab_id] | index($id) | not)])}]
      }') || { say "could not read the board"; return 1; }

  # A session's PR for one ticket is on no spec branch of its own: the open PRs nobody owns, nor an adopted session
  # lists, are matched by their issues.
  local unowned
  mapfile -t unowned < <(jq -r --argjson prs "$prs" --argjson ses "${ses:-null}" --argjson dec "$dec" '. as $b
    | select(any(.kids[]; .role == "implementation" and .issue and (.repo | not)))
    | $prs[] | select(.state == "OPEN") | (.number | tostring) as $n
    | select(($b.owned | has($n)) or ($ses.owners // {} | has($n)) or any($dec.adopted[]?; .pr == ($n | tonumber)) | not)
    | .number, .headRefName' <<<"$board")
  if [ ${#unowned[@]} -gt 0 ]; then
    if out=$(work_issues "${unowned[@]}" 2>"$state/$notify.gh-err"); then
      board=$(jq -c --arg found "$out" '([.kids[] | select(.role == "implementation" and .issue and (.repo | not))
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
  if [ "$free" -gt 0 ] && read_order; then
    repo=$(jq -r '.repo' <<<"$ordered")
    candidates=$(candidates "${ses:-null}" "$live" "$prs" "$dec" | jq -c --argjson recent "$recent" '[.[] | select(.number | tostring | IN($recent[]) | not)]') || return 1
    if [ "$candidates" = '[]' ]; then
      :
    elif [ ! -e "$(approval_file "$repo")" ]; then
      if [ ! -e "$state/$notify.unapproved" ]; then
        tell "starting nothing new in $repo: David has not approved its start list. Show it with \`$here/dispatch.sh --list\` and approve with \`$here/dispatch.sh --approve\`, both in the repo's checkout" &&
          : >"$state/$notify.unapproved"
      fi
    else
      rm -f "$state/$notify.unapproved"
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
  for i in "${!pids[@]}"; do
    item=${starts[$i]}
    n=$(jq -r '.n' <<<"$item") repo=$(jq -r '.repo' <<<"$item")
    if ended "${pids[$i]}"; then
      # A restart closes tabs by `tab`, so that stays the label.
      board=$(jq -c --argjson s "$item" 'if $s.kind == "new" then .kids += [{name: $s.name, role: "implementation", issue: $s.n, title: $s.title,
          tab: $s.label, inbox: $s.name, state: "working"}] else .kids |= map(if .name == $s.name then .tab = $s.label else . end) end' <<<"$board") || return 1
    else
      remember_failure "$failed" "${repo:+$repo#}$n"
      claimed=$(jq -r '.claimed // empty' <<<"$item")
      [ -z "$claimed" ] || "$slots" release spec --spec "$n" --repo "$claimed" || say "could not give back the spec slot of $claimed#$n"
    fi
  done

  # The sessions file, rewritten whole and only when it changed.
  new=$(jq -c --argjson ses "${ses:-null}" --argjson dec "$dec" --arg repo "$(jq -r '.repo // empty' <<<"${ordered:-null}")" --arg at "$(date -u +%FT%TZ)" '
    ($ses // {version: 1, repo: ($dec.repo // $repo)}) as $s | .owned as $owned
    | $s + {version: 1, updated_at: $at, kids: [.kids[] | del(.gone, .closed, .held)]}
    # Each kid PR seen goes into owners (an entry already there wins), so the train finds who to tell once the kid is dropped.
    | if $owned == {} then . else .owners = $owned + ($s.owners // {}) end' <<<"$board") || return 1
  if [ -z "$ses" ] && [ "$(jq -c '.kids' <<<"$new")" = "[]" ]; then
    return 0
  fi
  if [ "$(jq -cS 'del(.updated_at)' <<<"$new")" != "$(jq -cS 'del(.updated_at)' <<<"${ses:-null}")" ]; then
    jq . <<<"$new" >"$sessions.tmp.$$" && mv "$sessions.tmp.$$" "$sessions" || { say "could not write $sessions"; return 1; }
  fi
}

# {board: the project's id or null, field: the Priority field (the issue field, else the board's, then with its
# `project`) or null, issues: [every open issue, with `unset` or `unread` true for such a Priority]}
sweep() {
  local query out picked=''
  [ -n "$project" ] && picked=" picked:projectV2(number:$project){id $board_fields}"
  query='query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){'
  query+='issueFields(first:50){nodes{... on IssueFieldSingleSelect{id name options{id name description}}}} '
  query+="projectsV2(first:20,orderBy:{field:NUMBER,direction:ASC}){nodes{id number closed $board_fields}}$picked "
  query+='issues(first:100,after:$endCursor,states:OPEN){pageInfo{hasNextPage endCursor} nodes{id number title '
  query+='...v parent{number ...v}}}}} '$priority_fragment
  if ! out=$(gh api graphql --paginate -F owner='{owner}' -F name='{repo}' -f query="$query" 2>"$state/$notify.gh-err") ||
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
    if ! out=$(gh api graphql -f project="$board" -f content="$id" \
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

priority_card() { # priority_card SWEEP: today's card session, once it is time and nothing holds it. A day with an unread
  # issue stays open: the card file then has `asked`, the issues already put to the user that day.
  local at today last asked unread missing k values prompt inherited
  [ -n "$ws" ] || return 0
  jq -e '.field != null' <<<"$1" >/dev/null || return 0
  at=$(jq -r '.priority_at // empty' "$decisions" 2>/dev/null)
  [[ $at =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || at=10:00
  today=$(date -d "@$now" +%F)
  [[ $(date -d "@$now" +%H:%M) < $at ]] && return 0
  last=$(cat "$card" 2>/dev/null)
  asked='[]'
  if [ "$(jq -r '.date // empty' <<<"$last" 2>/dev/null)" = "$today" ]; then
    asked=$(jq -ce '.asked | arrays' <<<"$last" 2>/dev/null) || return 0
  fi
  ! recently_failed "$failed" | grep -qx card || return 0
  ! jq -e --arg n "$card_agent" 'any(.result.agents[]; .name == $n)' <<<"$agents" >/dev/null || return 0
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
  prompt="Run $mail claim $card_agent, your inbox. Then read $here/priority-card.md and follow it: the daily Priority card, where $k open issues have no Priority: none of their own, none from a parent spec and none from work they block. The repo's Priority values: $values. The issues and the field's ids are in $card. You report to $notify with $mail send $notify 'from $card_agent: …'. First read the standing orders in ${decisions%.decisions.json}.orders.md if it exists; its rules bind you"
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
  local verdict prompt
  "$retro" measure --state "$retro_state" >/dev/null 2>"$state/$notify.retro-err" || say "retro measure: $(cat "$state/$notify.retro-err")"
  verdict=$("$retro" check --state "$retro_state" --checkout "$checkout" 2>"$state/$notify.retro-err") || { say "retro check: $(cat "$state/$notify.retro-err")"; return 0; }
  # it succeeds without the retro notes when GitHub cannot list them
  [ ! -s "$state/$notify.retro-err" ] || say "retro check: $(cat "$state/$notify.retro-err")"
  case $verdict in
    run)
      may_start || return 0
      # In the background, without the lock: the models take minutes, and the script runs one at a time.
      "$retro" run --state "$retro_state" --checkout "$checkout" </dev/null >>"$state/$notify.retro.log" 2>&1 9>&- &
      ;;
    card)
      [ "$1" = 0 ] && [ -n "$ws" ] || return 0
      ! recently_failed "$failed" | grep -qx retro || return 0
      ! jq -e --arg n "$retro_agent" 'any(.result.agents[]; .name == $n)' <<<"$agents" >/dev/null || return 0
      may_start || return 0
      prompt="Run $mail claim $retro_agent, your inbox. Then read $here/retro-card.md and follow it: the automatic retro has one suggestion for the user, in $retro_state. The retro script is $retro. You report to $notify with $mail send $notify 'from $retro_agent: …'. First read the standing orders in ${decisions%.decisions.json}.orders.md if it exists; its rules bind you"
      if ! start "$retro_agent" "$ws" 'ask retro' "$prompt" "for the retro card"; then
        remember_failure "$failed" retro
        return 0
      fi
      free=$((free - 1))
      "$retro" opened --state "$retro_state"
      list_ask "$retro_agent" 'ask retro' 'retro suggestion'
      ;;
  esac
}

unread_logged='' # what log_unread last logged
cycle() { # one round, then the board and the card, which the round never depends on
  local rc swept
  agents='' ws='' free='' ordered='' order_failed=0 now=${DISPATCH_NOW:-$(date +%s)}
  round
  rc=$?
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
  [ "$stop" = 1 ] && exit 0
  sleep "$interval" & sleeper=$!
  wait "$sleeper"
  [ "$stop" = 1 ] && exit 0
  sleeper=''
done
