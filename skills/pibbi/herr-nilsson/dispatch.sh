#!/bin/bash
# dispatch.sh: the dispatcher. Starts the work on herr-nilsson's `plan` while the machine has room, restarts
# dead implementation sessions, adds open issues to the project board, starts the daily Priority card and runs the
# automatic retro. No LLM of its own: tingfinn runs it as a child (`--dispatch`).
#
#   dispatch.sh --notify <herr-nilsson agent> --decisions <file> --sessions <file> [--project <n>] [--interval <s>] [--once]
#
# Run it from the repo's checkout (new tabs open there). Each round (every --interval seconds, default 60; --once runs
# one round and exits 0, 1 when herdr, gh or a board file could not be read):
#   - The sessions file is brought up to date: each implementation session gets its spec branch (`spec/<n>-…`) and PR,
#     and the PR goes into `owners` (an entry there already stays), so the merge train still tells it once it is dropped.
#     One whose agent is gone is dropped when its PR merged or closed or, with no spec PR, its issue is off `plan`
#     (herr-nilsson cancels a session by dropping its item from `plan`); a herdr agent `grill-<slug>` in the repo's
#     workspace (a spec session herr-nilsson started) is listed with `role: "spec"` while it lives.
#   - At most one start, while capacity.sh says go: first an implementation session whose agent is gone and that was
#     not dropped (its old tab, by its `tab` label, closed; then restarted under the same name; it resumes from
#     RESUME.md), else the first `plan` item whose issue (its last `(#<n>)`) has no session, no merged `spec/<n>-…` PR, a
#     Priority (below) and no open issue blocking it (its `blocked_by` dependencies; unreadable, it waits). A start is a
#     tab in the repo's workspace labelled `#<n> <short>` (the plan item's `short`, else the first 3 words of its title,
#     else of the session's; the session's `tab` is set to it), the agent spec<n>-owner in it and the kickoff prompt
#     (every start goes through start.sh, which checks that a turn began and that the name is right); the session first
#     reads herr-nilsson's standing orders (<owner_repo>.orders.md beside the decisions file), if any, then claims its
#     own inbox, spec<n>-owner. A `plan` entry whose `item` is not a string is
#     skipped.
#   - An issue's Priority is its issue field Priority, else the Priority field of its item on the board (below). In a repo
#     with either field, a plan item starts only with a Priority on its issue, else on its parent spec's (one query a
#     round, for all items that could start); a restart needs none. Items without one are
#     mailed to herr-nilsson once (kept in <owner_repo>.unprioritized.json beside the decisions file), and again only
#     if they had one and lost it. A Priority it cannot read (the board or the item on it too) is
#     not unset: it holds the item for the round, logged, not mailed.
#   - A session with an unexpired ${XDG_STATE_HOME:-~/.local/state}/pibbi/restarting/<name>.json mark counts as
#     alive: it is not dropped, restarted or started again, until the mark expires or is removed.
#   - A `- hold-spec: #<n> <why>` line in the standing orders keeps that plan item from starting; a restart is not held.
#   - A failed start is mailed to herr-nilsson, and the item stays on `plan`, retried after DISPATCH_RETRY_S (600).
#   - After that, the open issues (never PRs) are read in one paginated query. At most 10 a round not yet on the
#     board tingfinn shows (--project, which tingfinn passes on, else the repo's lowest-numbered open linked project;
#     none, nothing is added) are added. A failed add is logged, ends the round's adding and is retried after
#     DISPATCH_RETRY_S. No Priority is ever set.
#   - Once a day, from the decisions file's `priority_at` (HH:MM local; unset or unreadable, 10:00) on, in a repo with
#     a Priority field (on its issues or its board): the open issues without their own or their parent's Priority go to one card session,
#     ask-priorities-<repo> in a tab `ask priorities` (priority-card.md), listed in the sessions file. It is that
#     round's one start, needs capacity.sh's go and waits while the last card session lives; none missing, no session
#     that day. An issue whose Priority it cannot read is logged and keeps the day open: the card goes out for the
#     others, and a later one that day for those it then reads as missing. The day and the issues are in
#     <owner_repo>.priority-card.json beside the decisions file.
#   - A `plan` item `(#<n> in <owner/name>)` is another repo's: its Priority (on that repo's own board, not --project's), blockers and
#     spec PR are read there, its session spec<n>-<name>-owner starts in that repo's checkout under ~/repos (none: mailed, retried) and carries
#     `repo` in the sessions file.
#   - The automatic retro (scripts/retro-check.ts, state in <owner_repo>.retro.json beside the decisions file): each
#     round asks it, without a model, what is due. `run` starts it in the background while capacity.sh says go; `card`
#     starts ask-retro-<repo> in a tab `ask retro` (retro-card.md) as that round's one start. Before that it has the
#     script measure each accepted change whose PR merged seven days ago (`measure`).
# It is the only writer of the sessions file (schema: tingfinn/README.md, The board files), rewritten whole (a temp
# file, then mv) only when it changed. It never writes the decisions file.
#
# The repo's workspace is the one <herr-nilsson agent> runs in, else the one labelled with the repo's name (the agent
# name without `herr-nilsson-`). State (the lock, failed starts) is in
# ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/dispatch/. Exit 2: bad arguments; exit 3: another dispatcher runs for
# the same herr-nilsson. Test seams: herdr and gh come from PATH; DISPATCH_CAPACITY names the capacity script (default:
# the sibling capacity.sh), DISPATCH_RETRO the retro script (default: scripts/retro-check.ts); DISPATCH_NOW is the clock, in epoch seconds.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
capacity=${DISPATCH_CAPACITY:-$here/capacity.sh}
mail=$here/mail.sh
retro=${DISPATCH_RETRO:-$here/../../../scripts/retro-check.ts}
retry=${DISPATCH_RETRY_S:-600}

# SIGUSR1 (tingfinn, to restart): end after this round; a merge or a start in progress is finished.
stop=0 sleeper=''
trap 'stop=1; [ -z "$sleeper" ] || kill "$sleeper" 2>/dev/null' USR1

usage() {
  sed -n '6p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

notify='' decisions='' sessions='' project='' interval=60 once=0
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
    *) usage ;;
  esac
done
[ -n "$notify" ] && [ -n "$decisions" ] && [ -n "$sessions" ] || usage
[[ $interval =~ ^[1-9][0-9]*$ ]] || usage
[[ $project =~ ^([1-9][0-9]*)?$ ]] || usage

state="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/dispatch"
mkdir -p "$state" || exit 2
exec 9>"$state/$notify.lock"
flock -n 9 || { echo "dispatch: another dispatcher runs for $notify" >&2; exit 3; }
failed=$state/$notify.failed # "<n> <epoch>" per failed start
checkout=$PWD
unprioritized=${decisions%.decisions.json}.unprioritized.json # the issues mailed as having no Priority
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
  printf '%s' "/implement-spec $1 — started by the dispatcher for $notify: ${3:+the ticket is $3#$1, and you are in that repo; }first read the standing orders in $orders if it exists (its rules bind you; read it again before you queue a merge), then run $mail claim $name, your inbox; you report to $notify with $mail send $notify 'from $name: …'; decide: is for what $notify can settle, a decision that is the user's you open yourself as a card (ask_user_question) in your own tab, mailing waiting: first; never notify the user. Past ~130k context Pibbi's inbox extension prompts you: hand off to a fresh session at your next natural stop (RESUME.md); a ticket subagent past it returns at its next natural stop with what is left, and a fresh one takes that over. Review once, with verify_gate: no review subagent per ticket or per fix"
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

unblocked() { # unblocked BOARD: the first of BOARD's plan items whose issue has no open blocker; logs why it skips one
  local item n repo base out open what
  while read -r item; do
    n=$(jq -r '.issue' <<<"$item") repo=$(jq -r '.repo // empty' <<<"$item")
    what=$repo#$n base=$repo
    [ -n "$base" ] || base='{owner}/{repo}'
    if ! out=$(gh api "repos/$base/issues/$n/dependencies/blocked_by?per_page=100" 2>&1) \
      || ! open=$(jq -er '[.[] | select(.state == "open") | "#\(.number)"] | join(", ")' <<<"$out" 2>/dev/null); then
      say "could not read the blockers of $what: $out" >&2
    elif [ -n "$open" ]; then
      say "$what waits: blocked by $open" >&2
    else
      printf '%s\n' "$item"
      return
    fi
  done < <(jq -c '.plan[]' <<<"$1")
}

priorities() { # priorities BOARD [REPO]: {"<n>": "set"|"unset"|"unread"} for BOARD's plan items of this repo, or of REPO
  # (keys "<REPO>#<n>"), in one query; logs what it cannot read
  local query out res repo=${2:-} owner='{owner}' name='{repo}' board picked=$project
  [ -z "$repo" ] || owner=${repo%/*} name=${repo#*/} picked='' # --project is this repo's
  board=$(jq -c --arg r "$repo" '.plan |= map(select((.repo // "") == $r))' <<<"$1")
  query=$(jq -r --arg fields "$board_fields" --arg picked "$picked" '"query($owner:String!,$name:String!){repository(owner:$owner,name:$name){"
    + "issueFields(first:50){nodes{... on IssueFieldSingleSelect{name}}} "
    + "projectsV2(first:20,orderBy:{field:NUMBER,direction:ASC}){nodes{id number closed \($fields)}} "
    + (if $picked == "" then "" else "picked:projectV2(number:\($picked)){id \($fields)} " end)
    + ([.plan[].issue] | unique | map("i\(.):issue(number:\(.)){...v parent{...v}}") | join(" "))
    + "}} "' <<<"$board")$priority_fragment || return 1
  # gh exits 1 on any GraphQL error, with the rest of the answer still on stdout: an issue it did answer for counts.
  out=$(gh api graphql -F owner="$owner" -F name="$name" -f query="$query" 2>"$state/$notify.gh-err")
  if ! res=$(jq -ce --argjson board "$board" --arg repo_id "${repo:+$repo#}" --arg picked "$picked" "$priority_jq"'
    (.errors // []) as $errors | .data.repository as $repo
    | if ($repo.issueFields.nodes | type) != "array" or any($errors[]; (.path[1]? // "issueFields") == "issueFields") then empty else
      any($repo.issueFields.nodes[]; .name == "Priority") as $field
      | ($repo | board($picked)) as $b
      | [$board.plan[].issue] | unique | map(. as $n | "i\($n)" as $a | {key: "\($repo_id)\($n)", value:
          (if ($field | not) and $b == null then "set"
           elif $repo[$a] == null then "unread"
           else ($repo[$a] | priority($b)) as $p
             | if $p != "set" and any($errors[]; .path[1]? == $a) then "unread" else $p end
           end)}) | from_entries
    end' <<<"$out" 2>/dev/null); then
    say "could not read the Priority of the plan's issues: $(cat "$state/$notify.gh-err") $out" >&2
    return 1
  fi
  jq -r --argjson res "$res" 'def why($n): [.errors[]? | select(.path[1]? == "i\($n)") | .message] | join("; ")
      | if . == "" then "the project board, or the issue\u0027s item on it, could not be read" else . end;
    . as $out | $res | to_entries[] | select(.value == "unread") | .key as $k | "\($k) \($out | why($k | sub(".*#"; "")))"' <<<"$out" |
    while read -r n why; do
      case $n in *'#'*) ;; *) n="#$n" ;; esac
      say "could not read the Priority of $n: $why" >&2
    done
  printf '%s\n' "$res"
}

ask_priorities() { # ask_priorities PRIORITIES: mails the items newly without a Priority; one that got one is forgotten
  local mailed new kept
  mailed=$(jq -c . "$unprioritized" 2>/dev/null) || mailed='[]'
  [ -n "$mailed" ] || mailed='[]'
  new=$(jq -c --argjson mailed "$mailed" '[to_entries[] | select(.value == "unset") | .key | tonumber? // .] - $mailed' <<<"$1")
  kept=$(jq -c --argjson mailed "$mailed" '. as $p | $mailed | map(select($p["\(.)"] != "set"))' <<<"$1")
  if [ "$new" != "[]" ] && tell "$(jq -r 'map(if type == "number" then "#\(.)" else . end) | join(", ")' <<<"$new") not started: no Priority, its own or its parent spec's. The user sets it, in the daily Priority card or on the board, and the next round starts it"; then
    kept=$(jq -c --argjson new "$new" '. + $new' <<<"$kept")
  fi
  if [ "$kept" != "$mailed" ]; then
    printf '%s\n' "$kept" >"$unprioritized.tmp.$$" && mv "$unprioritized.tmp.$$" "$unprioritized" || say "could not write $unprioritized"
  fi
}

round() {
  local tabs prs dec ses recent marked board unknown n name kind title label new item prio repo other others dir key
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
  prs=$(gh pr list --state all --limit 200 --json number,headRefName,state 2>&1) || { say "gh pr list: $prs"; return 1; }
  dec=$(jq -c 'if .version == 1 then . else error("decisions file: schema version \(.version)") end' "$decisions" 2>&1) ||
    { [ -e "$decisions" ] && { say "$dec"; return 1; }; dec='{}'; }
  [ -n "$dec" ] || dec='{}'
  ses=$(jq -c 'if .version == 1 then . else error("sessions file: schema version \(.version)") end' "$sessions" 2>&1) ||
    { [ -e "$sessions" ] && { say "$ses"; return 1; }; ses=''; }
  recent=$(recently_failed "$failed" | jq -R . | jq -sc .)
  # The PRs of the other repos the plan's items `(#<n> in <owner/name>)` and sessions are in.
  others='{}'
  for repo in $(jq -rn --argjson dec "$dec" --argjson ses "${ses:-null}" '
    [(($dec.plan // [])[] | objects | .item | strings | scan("\\(#[0-9]+ in ([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)")[0]),
     (($ses // {}).kids // [] | .[].repo // empty)] | unique - [$dec.repo] | .[]'); do
    other=$(gh pr list -R "$repo" --state all --limit 200 --json number,headRefName,state 2>&1) || { say "gh pr list -R $repo: $other"; return 1; }
    others=$(jq -c --arg r "$repo" --argjson p "$other" '.[$r] = $p' <<<"$others") || return 1
  done

  # The board as this round sees it: the kids brought up to date, who is unknown, and the one start it may make.
  board=$(jq -n -c --argjson agents "$agents" --argjson tabs "$tabs" --argjson prs "$prs" --argjson dec "$dec" \
    --argjson ses "${ses:-null}" --argjson recent "$recent" --argjson others "$others" --arg ws "$ws" --arg notify "$notify" '
    def bare: sub("^\\[[0-9]+\\]\\s*"; "");
    # A session tab label: "#<n> <short>", else the first 3 words of the title.
    def tablabel($n; $short; $title): ($short // "" | if . == "" then ($title // "" | [splits("\\s+") | select(. != "")][:3] | join(" ")) else . end)
      | if . == "" then "#\($n)" else "#\($n) \(.)" end;
    # An issue of this repo, or of another one.
    def id: if .repo then "\(.repo)#\(.issue)" else "\(.issue)" end;
    def specpr($n; $repo): [(if $repo then $others[$repo] // [] else $prs end)[] | select(.headRefName | startswith("spec/\($n)-"))]
      | (map(select(.state == "OPEN")) + map(select(.state == "MERGED")) + map(select(.state == "CLOSED")))[0];
    # A plan entry is {item: "<text> (#<n>…)"}: its issue opens the last such parenthesis, since the text may name
    # others. Any other shape is skipped, not fatal to the round.
    [($dec.plan // [])[] | select(type == "object" and (.item | type) == "string")
      | ([.item | scan("\\(#([0-9]+)(?: in ([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+))?")] | last) as $ref | select($ref)
      | {issue: ($ref[0] | tonumber), repo: (if $ref[1] == $dec.repo then null else $ref[1] end), title: (.item | sub("\\s*\\([^()]*\\)\\s*$"; "")),
         short: ((.short | strings) // null)}
      | .label = tablabel(.issue; .short; .title)] as $plan
    | ([$agents.result.agents[] | .name // empty]) as $live
    | [$agents.result.agents[] | select(.workspace_id == $ws)] as $here
    | ($tabs.result.tabs | map({key: .tab_id, value: (.label | bare)}) | from_entries) as $tab
    | (($ses // {}).kids // []) as $old
    | [$old[]
        | if .role == "implementation" and .issue then
            specpr(.issue; .repo) as $p | if $p then .branch = $p.headRefName | .pr = $p.number else . end
            | .gone = (.name as $n | $live | index($n) | not)
            | .closed = (if $p then $p.state != "OPEN" else (id | IN($plan[] | id) | not) end)
          else .gone = (.name as $n | $live | index($n) | not) | .closed = true end] as $seen
    | [$seen[] | select((.gone and .closed) | not)] as $kept
    | ($kept + [$here[] | select((.name // "") | startswith("grill-")) | .name as $n
        | select([$kept[].name] | index($n) | not)
        | {name: $n, role: "spec", title: ($n | ltrimstr("grill-")), tab: ($tab[.tab_id] // ""), state: "grilling"}
        | if .tab == "" then del(.tab) else . end]) as $kids
    | {
        kids: $kids,
        owned: [$seen[] | select(.pr and (.repo | not)) | {key: (.pr | tostring), value: .name}] | from_entries,
        restart: ([$kids[] | select(.gone and (id | IN($recent[]) | not))][0]
          | if . then .label = (id as $n | [$plan[] | select(id == $n)][0].label // tablabel(.issue; null; .title))
            | .oldtabs = (.tab as $l | [$tab | to_entries[] | select(.value == $l and $l != null) | .key
              | select(. as $id | [$here[].tab_id] | index($id) | not)]) else . end),
        plan: ([$plan[] | id as $n
          | select([$kids[] | id] | index($n) | not)
          | select(specpr(.issue; .repo).state != "MERGED")
          | select($n | IN($recent[]) | not)])
      }') || { say "could not read the board"; return 1; }

  # A `- hold-spec: #<n> <why>` standing order holds that one item of this repo; the rest of the plan goes on.
  local held
  held=$(sed -nE 's/^[-*] *hold-spec: *#?([0-9]+)([^0-9].*)?$/\1/p' "${decisions%.decisions.json}.orders.md" 2>/dev/null | jq -sc .)
  board=$(jq -c --argjson held "${held:-[]}" '.plan |= map(select((.repo // "") != "" or (.issue | IN($held[]) | not)))' <<<"$board")

  # One start a round, while capacity.sh says go.
  kind='' n=''
  if n=$(jq -er '.restart.issue' <<<"$board"); then
    kind=restart label=$(jq -r '.restart.label' <<<"$board")
  elif jq -e '.plan | length > 0' <<<"$board" >/dev/null; then
    kind=plan
  fi
  if [ -n "$kind" ] && ! (cd "$checkout" && "$capacity" >/dev/null 2>&1); then kind=''; fi
  if [ "$kind" = plan ]; then # the first item with a Priority that no open issue blocks
    item='' prio='{}'
    for repo in $(jq -r '[.plan[] | .repo // "."] | unique[]' <<<"$board"); do # "." is this repo
      other=$(priorities "$board" "${repo#.}") || continue
      prio=$(jq -c --argjson more "$other" '. + $more' <<<"$prio")
    done
    if [ "$prio" != '{}' ]; then
      ask_priorities "$prio"
      jq -r 'to_entries[] | select(.value == "unset") | .key | if contains("#") then . else "#\(.)" end' <<<"$prio" | while read -r n; do say "$n waits: no Priority"; done
      item=$(unblocked "$(jq -c --argjson p "$prio" '.plan |= map(select($p[if .repo then "\(.repo)#\(.issue)" else "\(.issue)" end] == "set"))' <<<"$board")")
    fi
    if [ -n "$item" ]; then
      n=$(jq -r '.issue' <<<"$item") title=$(jq -r '.title' <<<"$item") label=$(jq -r '.label' <<<"$item")
      repo=$(jq -r '.repo // empty' <<<"$item")
      name=spec$n-owner
      if [ -n "$repo" ]; then
        other=${repo#*/} other=${other,,}
        name=spec$n-${other//[^a-z0-9-]/-}-owner
      fi
    else
      kind=''
    fi
  elif [ "$kind" = restart ]; then
    name=$(jq -r '.restart.name' <<<"$board") repo=$(jq -r '.restart.repo // empty' <<<"$board")
  fi
  if [ -n "$kind" ]; then
    key=${repo:+$repo#}$n dir=$checkout
    if [ -n "$repo" ] && ! dir=$("$retro" repo-dir --checkout "$checkout" --repo "$repo"); then
      tell "could not start $name for $repo#$n: no checkout of $repo under ~/repos"
      remember_failure "$failed" "$key"
      kind=''
    fi
  fi
  if [ -n "$kind" ]; then
    if [ "$kind" = restart ]; then # the dead session's old tab (its sessions entry's tab, holding no live agent) goes first
      for tab in $(jq -r '.restart.oldtabs[]?' <<<"$board"); do herdr tab close "$tab" >/dev/null 2>&1; done
    fi
    started=1
    if start "$name" "$ws" "$label" "$(kickoff "$n" "$name" "$repo")" "for ${repo:-}#$n" "$dir"; then
      if [ "$kind" = plan ]; then
        board=$(jq -c --argjson n "$n" --arg name "$name" --arg repo "$repo" --arg t "$title" --arg l "$label" '.kids += [{name: $name, role: "implementation",
          issue: $n, title: $t, tab: $l, inbox: $name, state: "working"} + if $repo == "" then {} else {repo: $repo} end]' <<<"$board")
      else # restart closes tabs by `tab`, so it stays the label
        board=$(jq -c --arg name "$name" --arg l "$label" '.kids |= map(if .name == $name then .tab = $l else . end)' <<<"$board")
      fi
    else
      remember_failure "$failed" "$key"
    fi
  fi

  # The sessions file, rewritten whole and only when it changed.
  new=$(jq -c --argjson ses "${ses:-null}" --argjson dec "$dec" --arg at "$(date -u +%FT%TZ)" '
    ($ses // {version: 1, repo: ($dec.repo // "")}) as $s | .owned as $owned
    | $s + {version: 1, updated_at: $at, kids: [.kids[] | del(.gone, .closed)]}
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
  local at today last asked unread missing k values prompt
  [ "$started" = 0 ] && [ -n "$ws" ] || return 0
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
  missing=$(jq -c --argjson asked "$asked" '[.issues[] | select(.unset and (.number | IN($asked[]) | not)) | {number, id, title, parent}]' <<<"$1")
  k=$(jq 'length' <<<"$missing")
  unread=$(jq 'any(.issues[]; .unread)' <<<"$1")
  if [ "$k" = 0 ]; then
    [ "$unread" = false ] || return 0
    card_day "$(jq -nc --arg d "$today" '{date: $d}')"
    return
  fi
  (cd "$checkout" && "$capacity" >/dev/null 2>&1) || return 0
  # Written before the start, so a dispatcher that dies in it cannot start a second card.
  card_day "$(jq -c --arg d "$today" --argjson issues "$missing" --argjson asked "$asked" --argjson unread "$unread" '
    {date: $d, field, issues: $issues} + if $unread then {asked: ($asked + [$issues[].number])} else {} end' <<<"$1")" || return
  values=$(jq -r '[.field.options[].name] | join(", ")' <<<"$1")
  prompt="Run $mail claim $card_agent, your inbox. Then read $here/priority-card.md and follow it: the daily Priority card, where $k open issues have no Priority, their own or a parent spec's. The repo's Priority values: $values. The issues and the field's ids are in $card. You report to $notify with $mail send $notify 'from $card_agent: …'. First read the standing orders in ${decisions%.decisions.json}.orders.md if it exists; its rules bind you"
  if ! start "$card_agent" "$ws" "$card_tab" "$prompt" "for the Priority card"; then
    if [ -n "$last" ]; then card_day "$last"; else rm -f "$card"; fi
    remember_failure "$failed" card
    return
  fi
  started=1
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
  verdict=$("$retro" check --state "$retro_state" 2>"$state/$notify.retro-err") || { say "retro check: $(cat "$state/$notify.retro-err")"; return 0; }
  case $verdict in
    run)
      (cd "$checkout" && "$capacity" >/dev/null 2>&1) || return 0
      # In the background, without the lock: the models take minutes, and the script runs one at a time.
      "$retro" run --state "$retro_state" --checkout "$checkout" </dev/null >>"$state/$notify.retro.log" 2>&1 9>&- &
      ;;
    card)
      [ "$1" = 0 ] && [ -n "$ws" ] && [ "$started" = 0 ] || return 0
      ! recently_failed "$failed" | grep -qx retro || return 0
      ! jq -e --arg n "$retro_agent" 'any(.result.agents[]; .name == $n)' <<<"$agents" >/dev/null || return 0
      (cd "$checkout" && "$capacity" >/dev/null 2>&1) || return 0
      prompt="Run $mail claim $retro_agent, your inbox. Then read $here/retro-card.md and follow it: the automatic retro has one suggestion for the user, in $retro_state. The retro script is $retro. You report to $notify with $mail send $notify 'from $retro_agent: …'. First read the standing orders in ${decisions%.decisions.json}.orders.md if it exists; its rules bind you"
      if ! start "$retro_agent" "$ws" 'ask retro' "$prompt" "for the retro card"; then
        remember_failure "$failed" retro
        return 0
      fi
      started=1
      "$retro" opened --state "$retro_state"
      list_ask "$retro_agent" 'ask retro' 'retro suggestion'
      ;;
  esac
}

unread_logged='' # what log_unread last logged
cycle() { # one round, then the board and the card, which the round never depends on
  local rc swept
  agents='' ws='' started=0 now=${DISPATCH_NOW:-$(date +%s)}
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
