#!/bin/bash
# dispatch.sh: the dispatcher. Starts the approved work on herr-nilsson's `plan` while the machine has room, restarts
# dead implementation sessions and reports agents nobody knows. No LLM: tingfinn runs it as a child (`--dispatch`).
#
#   dispatch.sh --notify <herr-nilsson agent> --decisions <file> --sessions <file> [--interval <s>] [--once]
#
# Run it from the repo's checkout (new tabs open there). Each round (every --interval seconds, default 60; --once runs
# one round and exits 0, 1 when herdr, gh or a board file could not be read):
#   - The sessions file is brought up to date: each implementation session gets its spec branch (`spec/<n>-…`) and PR,
#     and the PR goes into `owners` (an entry there already stays), so the merge train still tells it once it is dropped.
#     One whose agent is gone is dropped when its PR merged or closed or, with no spec PR, its issue is off `plan`
#     (herr-nilsson cancels a session by dropping its item from `plan`); a herdr agent `grill-<slug>` in the repo's
#     workspace (a spec session herr-nilsson started) is listed with `role: "spec"` while it lives.
#   - An agent in the repo's workspace on neither board file (not herr-nilsson, not a kid, not adopted) is mailed to
#     herr-nilsson as `new agent <name> in <tab>`, once while it stays.
#   - At most one start, while capacity.sh says go: first an implementation session whose agent is gone and that was
#     not dropped (its old tab, by its `tab` label, closed; then restarted under the same name; it resumes from
#     RESUME.md), else the first `plan` item whose `#<n>` has no session and no merged `spec/<n>-…` PR. A start is a
#     tab in the repo's workspace labelled `#<n> <short>` (the plan item's `short`, else the first 3 words of its title,
#     else of the session's; the session's `tab` is set to it), `herdr agent start spec<n>-owner` in it and the kickoff
#     prompt; the session then claims its own inbox, spec<n>-owner. A `plan` entry whose `item` is not a string is
#     skipped.
#   - A failed start is mailed to herr-nilsson, and the item stays on `plan`, retried after DISPATCH_RETRY_S (600).
# It is the only writer of the sessions file (schema: tingfinn/README.md, The board files), rewritten whole (a temp
# file, then mv) only when it changed. It never writes the decisions file.
#
# The repo's workspace is the one <herr-nilsson agent> runs in, else the one labelled with the repo's name (the agent
# name without `herr-nilsson-`). State (the lock, reported agents, failed starts) is in
# ${XDG_STATE_HOME:-~/.local/state}/herr-nilsson/dispatch/. Exit 2: bad arguments; exit 3: another dispatcher runs for
# the same herr-nilsson. Test seams: herdr and gh come from PATH; DISPATCH_CAPACITY names the capacity script (default:
# the sibling capacity.sh).
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
capacity=${DISPATCH_CAPACITY:-$here/capacity.sh}
mail=$here/mail.sh
retry=${DISPATCH_RETRY_S:-600}

usage() {
  sed -n '5p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

notify='' decisions='' sessions='' interval=60 once=0
while [ $# -gt 0 ]; do
  case $1 in
    --notify | --decisions | --sessions | --interval)
      [ $# -ge 2 ] || usage
      case $1 in
        --notify) notify=$2 ;;
        --decisions) decisions=$2 ;;
        --sessions) sessions=$2 ;;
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

state="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/dispatch"
mkdir -p "$state" || exit 2
exec 9>"$state/$notify.lock"
flock -n 9 || { echo "dispatch: another dispatcher runs for $notify" >&2; exit 3; }
reported=$state/$notify.reported # agents mailed as new, one per line
failed=$state/$notify.failed     # "<n> <epoch>" per failed start
checkout=$PWD

say() { printf '%s dispatch: %s\n' "$(date -u +%FT%TZ)" "$*"; }
tell() {
  say "$*"
  "$mail" send "$notify" "from dispatcher: $*" >/dev/null 2>&1 || say "could not mail $notify"
}

kickoff() { # kickoff N: the brief of spec N's implementation session
  local name="spec$1-owner"
  printf '%s' "/implement-spec $1 — started by the dispatcher for $notify: first run $mail claim $name, your inbox; you report to $notify with $mail send $notify 'from $name: …'; never ask the user. Past ~130k context Pibbi's inbox extension prompts you: hand off to a fresh session at your next natural stop (RESUME.md); a ticket subagent past it returns at its next natural stop with what is left, and a fresh one takes that over. Review once, with verify_gate: no review subagent per ticket or per fix"
}

start() { # start N WS LABEL: tab LABEL, agent and kickoff for spec N's session in workspace WS; 0 on success, else mails why
  local n=$1 ws=$2 label=$3 name="spec$1-owner" out tab pane
  if ! out=$(herdr tab create --workspace "$ws" --cwd "$checkout" --label "$label" --no-focus 2>&1); then
    tell "could not start $name for #$n: tab create: $out"
    return 1
  fi
  tab=$(jq -r '.result.tab.tab_id // empty' <<<"$out" 2>/dev/null)
  pane=$(jq -r '.result.root_pane.pane_id // empty' <<<"$out" 2>/dev/null)
  if [ -z "$pane" ]; then
    tell "could not start $name for #$n: tab create gave no pane: $out"
    return 1
  fi
  if ! out=$(herdr agent start "$name" --kind pi --pane "$pane" -- --mcp-project-servers allow 2>&1); then
    herdr tab close "$tab" >/dev/null 2>&1
    tell "could not start $name for #$n: agent start: $out"
    return 1
  fi
  if ! out=$(herdr agent prompt "$name" "$(kickoff "$n")" 2>&1); then
    herdr tab close "$tab" >/dev/null 2>&1
    tell "could not start $name for #$n: kickoff prompt: $out"
    return 1
  fi
  say "started $name for #$n"
}

round() {
  local agents ws tabs prs dec ses now recent board unknown n name kind title label new
  agents=$(herdr agent list 2>&1) || { say "herdr agent list: $agents"; return 1; }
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
  now=$(date +%s)
  recent=$(awk -v now="$now" -v r="$retry" 'now - $2 < r {print $1}' "$failed" 2>/dev/null | jq -R 'tonumber? // empty' | jq -sc .)

  # The board as this round sees it: the kids brought up to date, who is unknown, and the one start it may make.
  board=$(jq -n -c --argjson agents "$agents" --argjson tabs "$tabs" --argjson prs "$prs" --argjson dec "$dec" \
    --argjson ses "${ses:-null}" --argjson recent "$recent" --arg ws "$ws" --arg notify "$notify" '
    def bare: sub("^\\[[0-9]+\\]\\s*"; "");
    # A session tab label: "#<n> <short>", else the first 3 words of the title.
    def tablabel($n; $short; $title): ($short // "" | if . == "" then ($title // "" | [splits("\\s+") | select(. != "")][:3] | join(" ")) else . end)
      | if . == "" then "#\($n)" else "#\($n) \(.)" end;
    def specpr($n): [$prs[] | select(.headRefName | startswith("spec/\($n)-"))]
      | (map(select(.state == "OPEN")) + map(select(.state == "MERGED")) + map(select(.state == "CLOSED")))[0];
    # A plan entry is {item: "<text> (#<n>…)"}; any other shape is skipped, not fatal to the round.
    [($dec.plan // [])[] | select(type == "object" and (.item | type) == "string")
      | {issue: ((.item | capture("#(?<n>[0-9]+)").n | tonumber)? // null), title: (.item | sub("\\s*\\([^()]*\\)\\s*$"; "")),
         short: ((.short | strings) // null)}
      | select(.issue != null) | .label = tablabel(.issue; .short; .title)] as $plan
    | ([$agents.result.agents[] | .name // empty]) as $live
    | [$agents.result.agents[] | select(.workspace_id == $ws)] as $here
    | ($tabs.result.tabs | map({key: .tab_id, value: (.label | bare)}) | from_entries) as $tab
    | (($ses // {}).kids // []) as $old
    | [$old[]
        | if .role == "implementation" and .issue then
            specpr(.issue) as $p | if $p then .branch = $p.headRefName | .pr = $p.number else . end
            | .gone = (.name as $n | $live | index($n) | not)
            | .closed = (if $p then $p.state != "OPEN" else (.issue | IN($plan[].issue) | not) end)
          else .gone = (.name as $n | $live | index($n) | not) | .closed = true end] as $seen
    | [$seen[] | select((.gone and .closed) | not)] as $kept
    | ($kept + [$here[] | select((.name // "") | startswith("grill-")) | .name as $n
        | select([$kept[].name] | index($n) | not)
        | {name: $n, role: "spec", title: ($n | ltrimstr("grill-")), tab: ($tab[.tab_id] // ""), state: "grilling"}
        | if .tab == "" then del(.tab) else . end]) as $kids
    | ([$kids[].name] + [($dec.adopted // [])[].name] + [$notify]) as $known
    | {
        kids: $kids,
        owned: [$seen[] | select(.pr) | {key: (.pr | tostring), value: .name}] | from_entries,
        unknown: [$here[] | (.name // .pane_id) as $n | select($known | index($n) | not)
          | {name: $n, tab: ($tab[.tab_id] // .tab_id)}],
        restart: ([$kids[] | select(.gone and (.issue | IN($recent[]) | not))][0]
          | if . then .label = (.issue as $n | [$plan[] | select(.issue == $n)][0].label // tablabel(.issue; null; .title))
            | .oldtabs = (.tab as $l | [$tab | to_entries[] | select(.value == $l and $l != null) | .key
              | select(. as $id | [$here[].tab_id] | index($id) | not)]) else . end),
        plan: ([$plan[] | .issue as $n
          | select([$kids[].issue] | index($n) | not)
          | select(specpr($n).state != "MERGED")
          | select($n | IN($recent[]) | not)][0])
      }') || { say "could not read the board"; return 1; }

  # New agents: mail each once while it stays; forget those that left.
  unknown=$(jq -r '.unknown[] | "\(.name)\t\(.tab)"' <<<"$board")
  while IFS=$'\t' read -r name tab; do
    [ -n "$name" ] || continue
    grep -qxF "$name" "$reported" 2>/dev/null || tell "new agent $name in $tab"
  done <<<"$unknown"
  cut -f1 <<<"$unknown" | grep . >"$reported.tmp"
  mv "$reported.tmp" "$reported"

  # One start a round, while capacity.sh says go.
  kind='' n=''
  if n=$(jq -er '.restart.issue' <<<"$board"); then
    kind=restart label=$(jq -r '.restart.label' <<<"$board")
  elif n=$(jq -er '.plan.issue' <<<"$board"); then
    kind=plan title=$(jq -r '.plan.title' <<<"$board") label=$(jq -r '.plan.label' <<<"$board")
  fi
  if [ -n "$kind" ] && (cd "$checkout" && "$capacity" >/dev/null 2>&1); then
    if [ "$kind" = restart ]; then # the dead session's old tab (its sessions entry's tab, holding no live agent) goes first
      for tab in $(jq -r '.restart.oldtabs[]?' <<<"$board"); do herdr tab close "$tab" >/dev/null 2>&1; done
    fi
    if start "$n" "$ws" "$label"; then
      if [ "$kind" = plan ]; then
        board=$(jq -c --argjson n "$n" --arg t "$title" --arg l "$label" '.kids += [{name: "spec\($n)-owner", role: "implementation",
          issue: $n, title: $t, tab: $l, inbox: "spec\($n)-owner", state: "working"}]' <<<"$board")
      else # restart closes tabs by `tab`, so it stays the label
        board=$(jq -c --argjson n "$n" --arg l "$label" '.kids |= map(if .name == "spec\($n)-owner" then .tab = $l else . end)' <<<"$board")
      fi
    else
      { grep -v "^$n " "$failed" 2>/dev/null; echo "$n $now"; } >"$failed.tmp" && mv "$failed.tmp" "$failed"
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

if [ "$once" = 1 ]; then
  round
  exit
fi
while :; do
  round
  sleep "$interval"
done
