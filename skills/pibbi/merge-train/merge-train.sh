#!/usr/bin/env bash
# Merge train for a repo, on GitHub or Gitea, whose main requires branches up to date and has no merge queue.
# Lands the open PRs that have auto-merge on, one at a time: brings the oldest BEHIND one level with
# main only while no other queued PR has CI running, so each merges on its own green run.
#   merge-train.sh [--notify <herdr agent>] [--interval <s>] [--hours <h>] [--once]
# Run from the repo's checkout. Writes one log line per round to stdout.
# A PR is pulled from the train (auto-merge off) and reported when it:
#   - fails a check twice on one head commit level with main (the first failure reruns the failed jobs once);
#   - conflicts with main (DIRTY; on Gitea, which also says so while it is still checking, DIRTY two rounds in a row
#     on one head);
#   - stays BLOCKED with no check failing or running for 3 rounds (review or threads open);
#   - is labelled needs-human: a human verifies it in a verify wizard first, then the label comes off.
# Reports (pulled #N, merged #N) go to the PR's owner, read from the board files in
# ${PI_CODING_AGENT_DIR:-~/.pi/agent}/herr-nilsson/<owner_repo>.{sessions,decisions}.json (<owner_repo> is what `forge repo key` prints: a Gitea repo's
# has its host before it): the sessions file's
# owners entry (one naming herr-nilsson only after the sessions below), then its kid with that pr or the PR's head
# branch, then the decisions file's adopted session with that pr (a kid's or adopted session's inbox when it has claimed one, else its agent name); on none, the first
# spec<n>-owner that has claimed its inbox, <n> being the number in the PR's branch (`<n>-…`), that issue's parent, an
# issue it closes or that one's parent (this repo's issues only: pr-lib.sh, work_issues); a PR with no owner goes to --notify, else to herr-nilsson-<repo>. They are sent through herr-nilsson's
# mail.sh: into the receiver's inbox when it has claimed one, else through `herdr agent prompt`. One that fails
# (agent busy with its user) is retried next round; one for a session that is gone (mail.sh exit 6) goes to
# herr-nilsson-<repo> instead, while his own waits for him.
# A PR the ready gate left waiting on a merge order (waiting-<pr> in the state dir) is checked again at the end of each
# round with order.sh: once it has nothing left to wait for the note goes, as it does for a merged or closed PR, and its
# owner is told `your turn #N`, unless the train runs the ready gate on it itself (below). Each successful check freshens the note; a failing one is logged once per error.
# A note the ready gate removed during the check stays removed, with no report.
# A green PR that nobody queued: once an open PR of this repo, not a draft and not labelled merge-later, has had the same
# head green (ci-green.sh) for 2 minutes, the train runs the ready gate for its owner, never with --yes, at the end of the
# round (run_gates). Once per head: gated-<pr> in the state dir holds the head the gate, whoever ran it, has judged, or
# that left the train unmerged. A `held` one is tried again once the standing orders change, a run that failed or found
# unread mail every round. not-ready, verify and held go to the owner, or to herr-nilsson-<repo> when that session cannot
# act: gone from herdr, or stopped on a usage limit; a PR no session owns is not queued: herr-nilsson-<repo> is told of it once.
# The train writes its state to status.json in the state dir at start, after each round and on exit
# (schema in SKILL.md); the work board (tingfinn) reads it.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mail="$here/../herr-nilsson/mail.sh"
. "$here/pr-lib.sh"

# SIGUSR1 (tingfinn, to restart): end after this round; a merge in progress is finished.
stop=0 sleeper=''
trap 'stop=1; [ -z "$sleeper" ] || kill "$sleeper" 2>/dev/null' USR1

notify="" interval=60 hours=12 once=0
while [ $# -gt 0 ]; do
  case $1 in
    --notify) notify=$2; shift 2 ;;
    --interval) interval=$2; shift 2 ;;
    --hours) hours=$2; shift 2 ;;
    --once) once=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

repo=$("$forge" repo view --json nameWithOwner -q .nameWithOwner) || { echo "not a GitHub or Gitea repo checkout" >&2; exit 2; }
key=$("$forge" repo key "$repo") && [ -n "$key" ] || { echo "cannot work out what $repo's files are named by" >&2; exit 2; }
state="${XDG_STATE_HOME:-$HOME/.local/state}/merge-train/$key"
gitea=0
[ "$key" = "${repo//\//_}" ] || gitea=1
mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9 || { echo "a train already runs for $repo" >&2; exit 3; }

log() { echo "$(date +%T) $*"; }

now() { date -u +%FT%TZ; }
started=$(now) stops=$(date -u -d "+$hours hours" +%FT%TZ)
last_merged=null last_pulled=null
if [ -s "$state/status.json" ]; then
  last_merged=$(jq -c '.last_merged // null' "$state/status.json" 2>/dev/null) || last_merged=null
  last_pulled=$(jq -c '.last_pulled // null' "$state/status.json" 2>/dev/null) || last_pulled=null
fi
# shown: the PRs status.json lists. Until the first round lists PRs it is the last known queue (CI unknown);
# a failed list keeps it.
shown=$(jq -c '[.queue[]? | {number: .pr, title, autoMergeRequest: {}, mergeStateStatus: .merge_state}]' \
  "$state/status.json" 2>/dev/null) || shown='[]'
[ -n "$shown" ] || shown='[]'
declare -A ci=() pulled=()

write_status() { # write_status true|false: the queue in landing order, atomically
  local n cis=""
  for n in "${!ci[@]}"; do cis+="$n ${ci[$n]}"$'\n'; done
  jq -n --argjson running "$1" --argjson pid $$ --arg repo "$repo" --arg started "$started" --arg stops "$stops" \
    --argjson prs "$shown" --arg cis "$cis" --arg pulls "${!pulled[*]}" --arg notify "$notify" \
    --argjson lm "$last_merged" --argjson lp "$last_pulled" '
    ($cis | split("\n") | map(select(. != "") | split(" ") | {(.[0]): .[1]}) | add // {}) as $ci
    | ($pulls | split(" ")) as $gone
    | [ $prs[] | select(.autoMergeRequest != null) | (.number | tostring) as $n | select($gone | index($n) | not)
        | {pr: .number, title, merge_state: .mergeStateStatus, ci: ($ci[$n] // ""), notify: $notify}
        | if .notify == "" then del(.notify) else . end ]
    | sort_by([.merge_state == "BEHIND", .pr]) as $q
    | {version: 1, repo: $repo, updated_at: (now | todate), running: $running, pid: $pid,
       started_at: $started, stops_at: $stops, queue: $q, next: ($q[0].pr // 0),
       last_merged: $lm, last_pulled: $lp}' >"$state/status.json.tmp" && mv "$state/status.json.tmp" "$state/status.json"
}
trap 'write_status false' EXIT
write_status true

nilsson="herr-nilsson-${repo#*/}" nilsson=${nilsson,,}
board="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson/$key"
mailroot="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/mail"
# owner_session N [BRANCH]: the session that owns PR N (head BRANCH) on the board; empty for none. Returns 1 when none is
# found and the forge could not be asked.
owner_session() {
  local who name box asked=0
  # An owners entry naming a session wins, with that kid's inbox; one naming herr-nilsson yields to a session holding the PR.
  who=$(jq -rn --argjson pr "$1" --arg branch "${2:-}" --slurpfile s <(cat "$board.sessions.json" 2>/dev/null) \
    --slurpfile d <(cat "$board.decisions.json" 2>/dev/null) '
    def box: "\(.name // "")\n\(.inbox // "")";
    ($s[0].owners[($pr | tostring)]? // "") as $o
    | first((select($o != "" and $o != "herr-nilsson") | first(($s[0].kids[]? | select(.name == $o) | box), $o)),
      ($s[0].kids[]? | select(.pr == $pr or ($branch != "" and .branch == $branch)) | box),
      ($d[0].adopted[]? | select(.pr == $pr) | box), ($o | select(. != ""))) // ""' 2>/dev/null)
  { read -r name; read -r box; } <<<"$who"
  # Its inbox when it has claimed one, else its agent name (mail.sh then prompts the agent), as tingfinn's tellerAt.
  [ -n "${box:-}" ] && [ -f "$mailroot/$box/pane" ] && name=$box
  # On no board: the implementation session of an issue the PR works on, the first that claimed its inbox (it lives and
  # reads mail). The branch's own number first; the forge is asked only when that one has none.
  if [ -z "$name" ]; then
    local issues='' n
    [[ ${2:-} =~ (^|/)([0-9]+)- ]] && issues=${BASH_REMATCH[2]}
    if [ -z "$issues" ] || [ ! -f "$mailroot/spec$issues-owner/pane" ]; then
      issues=$(work_issues "$1" "${2:-}" 2>"$state/issues.err") || { asked=1; log "cannot look up #$1's issues: $(paste -sd ' ' "$state/issues.err")" >&2; }
      issues=${issues#"$1"}
    fi
    for n in $issues; do
      [ -f "$mailroot/spec$n-owner/pane" ] && { name=spec$n-owner; break; }
    done
  fi
  [ "$name" = herr-nilsson ] && name=$nilsson
  [ -n "$name" ] || return $asked
  echo "$name"
}

owner() { # owner N [BRANCH]: its session, else --notify, else herr-nilsson
  local name
  name=$(owner_session "$@")
  echo "${name:-${notify:-$nilsson}}"
}

tell() { # tell WHO TEXT: log it and queue it for WHO
  log "$2"
  printf '%s\t%s\n' "$1" "from merge-train ($repo): $2" >>"$state/outbox"
}

report() { # report N TEXT [BRANCH]: log it and queue it for PR N's owner
  tell "$(owner "$1" "${3:-}")" "$2"
}

flush_outbox() {
  [ -s "$state/outbox" ] || return 0
  local to msg rc rest=()
  while IFS=$'\t' read -r to msg; do
    [ -n "$msg" ] || { msg=$to to=${notify:-$nilsson}; } # a line an older train queued, without its receiver
    MAIL_FROM_CODE=1 bash "$mail" send "$to" "$msg" >/dev/null 2>&1
    rc=$?
    [ $rc != 0 ] || continue
    [ $rc != 6 ] || [ "$to" = "$nilsson" ] || msg+=" You hear this because $to, who it was for, is gone." to=$nilsson
    rest+=("$to"$'\t'"$msg")
  done <"$state/outbox"
  if [ ${#rest[@]} -gt 0 ]; then printf '%s\n' "${rest[@]}" >"$state/outbox"; else : >"$state/outbox"; fi
}

# fails N WHAT WHY: log and count a round in which WHAT of PR N failed; exit 0 in the fifth in a row, when somebody is to
# be told. works N WHAT ends the row.
fails() {
  local f="$state/fails-$2-$1" c
  c=$(($(cat "$f" 2>/dev/null || echo 0) + 1))
  log "#$1: $3"
  echo "$c" >"$f"
  [ "$c" = 5 ]
}
works() { rm -f "$state/fails-$2-$1"; }
unreadable() { # unreadable N WHAT WHY: a queued PR that cannot be read, which keeps the train from levelling the others
  fails "$@" || return 0
  report "$1" "#$1 could not be read for 5 rounds, which holds up the PRs behind it: $3. The train keeps trying." \
    "$(jq -r --argjson n "$1" '.[] | select(.number == $n) | .headRefName // empty' <<<"$prs")"
}

# cannot_act WHO: exit 0, saying why, when WHO, a session, its inbox or its pane, is not among the agents herdr lists, or the last
# answer in its session file is a usage limit (the errors tingfinn's sessions.Limit knows). What cannot be read is no reason.
cannot_act() {
  local pane found
  pane=$(cat "$mailroot/$1/pane" 2>/dev/null)
  found=$(jq -r --arg n "$1" --arg p "$pane" 'if (.result.agents | type) != "array" then "unknown"
    else first(.result.agents[] | select(.name == $n or .pane_id == $n or ($p != "" and .pane_id == $p))
      | if .agent_session.kind? == "path" then .agent_session.value else "unknown" end) // "gone" end' <<<"${agents:-null}" 2>/dev/null)
  [ "$found" != gone ] || { echo gone; return 0; }
  [ -f "$found" ] || return 1
  tail -n 50 "$found" | jq -Rc 'fromjson? | select(.type == "message" and .message.role == "assistant") | .message.errorMessage // ""' 2>/dev/null |
    tail -n 1 | grep -qiE '\bhit your [a-z0-9 -]*limit|rate limit \((five_hour|seven_day[a-z_]*)\)' || return 1
  echo "stopped on a usage limit"
}

# stand_in N: herr-nilsson takes the place of $who when that session cannot act; $stopped then says so in a mail.
stand_in() {
  local why
  stopped=""
  [ -n "$agents" ] || agents=$(timeout 10 herdr agent list 2>/dev/null) || agents=null
  why=$(cannot_act "$who") || return 0
  log "#$1: $who is $why, so $nilsson stands in"
  stopped=" You hear this because its session, $who, is $why." who=$nilsson
}

# handed_over: the open PRs run_gates looks at, as `number head branch` lines.
handed_over() {
  jq -r '.[] | select(.autoMergeRequest == null and (.isDraft | not) and (.isCrossRepository | not)
    and ([.labels[]?.name | ascii_downcase] | index("merge-later") | not)) | [.number, .headRefOid, .headRefName // ""] | @tsv' <<<"$prs"
}

green_for=120
# run_gates: the ready gate for each PR that has been green and unqueued for $green_for seconds. Last in the round: a gate
# takes seconds, and its reports go out at once.
run_gates() {
  local n sha branch open f seen since who out rc why stopped agents=""
  [ "$listed" = 1 ] || return 0
  open=$(handed_over)
  # A closed PR leaves nothing behind; one no longer handed over starts its time again.
  for f in "$state"/{green-since,gated,unowned,fails-look,fails-gate}-*; do
    [ -e "$f" ] || continue
    n=${f##*-}
    case $f in
      */green-since-*) grep -q "^$n"$'\t' <<<"$open" || rm -f "$f" ;;
      *) jq -e --argjson n "$n" 'any(.[]; .number == $n)' <<<"$prs" >/dev/null || rm -f "$f" ;;
    esac
  done
  while IFS=$'\t' read -r n sha branch; do
    [ -n "$n" ] || continue
    # Just off the queue, or waiting for its turn: not ours yet.
    grep -qx "$n" "$state/tracked" || [ -e "$state/waiting-$n" ] && continue
    f=$state/gated-$n seen="" why=""
    read -r seen why 2>/dev/null <"$f"
    if [ "$seen" = "$sha" ]; then
      [ "$why" = held ] && { [ ! -e "$board.orders.md" ] || [ "$board.orders.md" -nt "$f" ]; } || continue
    fi
    "$here/ci-green.sh" --look "$sha" "$n" >/dev/null 2>"$state/gate.err"
    case $? in
      0) works "$n" look ;;
      1) works "$n" look; works "$n" gate; rm -f "$state/green-since-$n"; continue ;;
      *)
        if fails "$n" look "cannot read its CI: $(paste -sd ' ' "$state/gate.err")"; then
          who=$(owner "$n" "$branch")
          stand_in "$n"
          tell "$who" "#$n waits: its CI could not be read for 5 rounds. The train keeps trying.$stopped"
        fi
        continue ;;
    esac
    seen="" since=0
    read -r seen since 2>/dev/null <"$state/green-since-$n"
    if [ "$seen" != "$sha" ]; then
      echo "$sha $(date +%s)" >"$state/green-since-$n"
      continue
    fi
    [ $(($(date +%s) - since)) -ge $green_for ] || continue
    who=$(owner_session "$n" "$branch") || continue # the forge could not say whose it is: ask again
    if [ -z "$who" ]; then
      echo "$sha unowned" >"$f"
      [ -e "$state/unowned-$n" ] || tell "$nilsson" "#$n is green and not queued, and no session owns it: run the ready gate on it, or leave it."
      : >"$state/unowned-$n"
      continue
    fi
    stand_in "$n"
    out=$("$here/ready-gate.sh" --for "$sha" "$who" "$n" 2>"$state/gate.err")
    rc=$?
    out=${out%%$'\n'*}
    case $rc in
      0 | 3 | 6) works "$n" gate; log "ready gate: $out" ;;
      1 | 4 | 5)
        works "$n" gate
        seen=""
        read -r seen _ 2>/dev/null <"$f"
        if [ "$seen" = "$sha" ]; then
          tell "$who" "#$n is green but not queued: $out. Run the ready gate again once that is settled.$stopped"
        else
          log "ready gate: $out"
          rm -f "$state/green-since-$n"
        fi ;;
      7) fails "$n" gate "$out" && tell "$nilsson" "#$n is green and waits: $who has had unread mail for 5 rounds, so its merge was not asked about. The train keeps trying." ;;
      *) fails "$n" gate "the ready gate failed: $(paste -sd ' ' "$state/gate.err")" && tell "$who" "#$n is green and waits: the ready gate failed 5 rounds in a row, last with: $(tail -n 1 "$state/gate.err"). The train keeps trying.$stopped" ;;
    esac
  done <<<"$open"
  flush_outbox
}

pull() { # pull N REASON [UNTIL]: UNTIL ends the report's "queue it again once …" (default: fixed)
  "$forge" pr merge "$1" --disable-auto >/dev/null 2>&1
  rm -f "$state/green-blocked-$1" "$state/dirty-$1"
  pulled[$1]=1
  jq -r --argjson n "$1" '.[] | select(.number == $n) | "\(.headRefOid) pulled"' <<<"$prs" >"$state/gated-$1"
  last_pulled=$(jq -nc --argjson pr "$1" --arg at "$(now)" --arg reason "$2" '{pr: $pr, at: $at, reason: $reason}')
  report "$1" "pulled #$1 from the train: $2. Auto-merge is off; queue it again once ${3:-fixed}." \
    "$(jq -r --argjson n "$1" '.[] | select(.number == $n) | .headRefName // empty' <<<"$prs")"
}

# check_waits: tell the owner of each noted merge-order wait that has ended. Run after the round's own work, so a slow
# check delays none of it. A note it can check is freshened: tingfinn counts one for 15 minutes.
check_waits() {
  local f n st branch left error told=0
  for f in "$state"/waiting-*; do
    [ -e "$f" ] || continue
    n=${f##*/waiting-} st="" branch=""
    ! grep -qx "$n" "$state/tracked" || continue # just off the train, and not looked at yet: next round
    { read -r st; read -r branch; } < <("$forge" pr view "$n" --json state,headRefName -q '.state, (.headRefName // "")' 2>/dev/null)
    [ -n "$st" ] || continue # forge failed: keep the note
    if [ "$st" = OPEN ]; then
      if ! left=$(MERGE_TRAIN_REPO=$repo bash "$here/order.sh" --first "$n" 2>"$state/order.err"); then
        error=$(paste -sd ' ' "$state/order.err")
        if [ "$error" != "$(cat "$state/order-error-$n" 2>/dev/null)" ]; then
          echo "$error" >"$state/order-error-$n"
          log "#$n: cannot check its merge order: $error"
        fi
        continue
      fi
      rm -f "$state/order-error-$n"
      touch -c "$f"
      [ -z "$left" ] && [ -e "$f" ] || continue # the ready gate may have dropped the wait while order.sh ran
      # Two runs would ask about one merge twice, so the owner is not sent to the gate as well.
      if handed_over | grep -q "^$n"$'\t' && [ -n "$(owner_session "$n" "$branch")" ]; then
        log "#$n: nothing is left to wait for; the train runs the ready gate"
      else
        report "$n" "your turn #$n: nothing is left to wait for; run the ready gate again." "$branch"
        told=1
      fi
    fi
    rm -f "$f" "$state/order-error-$n"
  done
  [ $told = 0 ] || flush_outbox
}

end=$((SECONDS + hours * 3600))
touch "$state/tracked"
while :; do
  # PRs the ready gate queued. Taken before the list below, which then shows each one queued unless it already merged.
  for f in "$state"/queued-*; do
    [ -e "$f" ] || continue
    n=${f##*/queued-}
    grep -qx "$n" "$state/tracked" || echo "$n" >>"$state/tracked"
    rm -f "$f"
  done
  : >"$state/listing"
  if prs=$("$forge" pr list --state open --limit 100 --json number,title,autoMergeRequest,headRefOid,headRefName,labels,isDraft,isCrossRepository); then
    # A list does not say whether each can merge: the queued ones are asked, one at a time. No answer is UNKNOWN,
    # and one that cannot be asked is left alone this round.
    states="" unread=()
    for n in $(jq -r '.[] | select(.autoMergeRequest != null) | .number' <<<"$prs"); do
      # Queued: what was noted before this list is over, so a note found once it has left the train is newer than that.
      for f in "$state/gated-$n" "$state/waiting-$n"; do [ "$f" -nt "$state/listing" ] || rm -f "$f"; done
      if mss=$("$forge" pr view "$n" --json mergeStateStatus -q .mergeStateStatus 2>"$state/view.err"); then
        works "$n" view
      else
        unreadable "$n" view "cannot read its merge state: $(paste -sd ' ' "$state/view.err")"
        unread[$n]=1 mss=''
      fi
      states+="$n $mss"$'\n'
    done
    prs=$(jq -c --arg states "$states" '($states | split("\n") | map(split(" ") | select(length > 0) | {(.[0]): .[1]}) | add // {}) as $s
      | map(.mergeStateStatus = (($s[.number | tostring] // "") | if . == "" then "UNKNOWN" else . end))' <<<"$prs")
    listed=1 shown=$prs
  else
    listed=0 prs='[]'
  fi
  queued=$(jq -r '.[] | select(.autoMergeRequest != null) | "\(.number) \(.mergeStateStatus) \(.headRefOid)"' <<<"$prs")
  held=$(jq -r '.[] | select(.autoMergeRequest != null) | select([.labels[]?.name | ascii_downcase] | index("needs-human")) | .number' <<<"$prs")
  ci=() pulled=()

  # Tracked PRs that left the queue: merged, closed, or auto-merge turned off by someone.
  while read -r n; do
    [ -z "$n" ] && continue
    grep -q "^$n " <<<"$queued" && continue
    { read -r st; read -r branch; read -r sha; } < <("$forge" pr view "$n" --json state,headRefName,headRefOid -q '.state, (.headRefName // ""), (.headRefOid // "")' 2>/dev/null)
    [ -n "${st:-}" ] || continue # forge failed: ask again next round
    if [ "$st" = MERGED ]; then
      report "$n" "merged #$n." "${branch:-}"
      last_merged=$(jq -nc --argjson pr "$n" --arg at "$(now)" '{pr: $pr, at: $at}')
    elif [ "$listed" = 0 ]; then
      continue # without the list, an open PR may still be queued
    elif [ "$st" = OPEN ] && [ ! -e "$state/waiting-$n" ] && { [ ! -e "$state/gated-$n" ] || grep -q ' queued$' "$state/gated-$n"; }; then
      # Somebody took it off: that head stays off. Any note but `queued`, which put it on the train, is newer: the train
      # pulled it or the gate has run since.
      echo "$sha dequeued" >"$state/gated-$n"
    fi
    rm -f "$state/dirty-$n"
    sed -i "/^$n\$/d" "$state/tracked"
  done <"$state/tracked"

  in_flight=0 behind=""
  while read -r n mss sha; do
    [ -z "$n" ] && continue
    grep -qx "$n" "$state/tracked" || echo "$n" >>"$state/tracked"
    [ "$mss" = DIRTY ] || rm -f "$state/dirty-$n"
    if grep -qx "$n" <<<"$held"; then pull "$n" "it is labelled needs-human: a human verifies it first" "approved"; continue; fi
    if [ -n "${unread[$n]:-}" ]; then in_flight=1; continue; fi
    if [ "$mss" = DIRTY ]; then
      if [ $gitea = 0 ] || [ "$(cat "$state/dirty-$n" 2>/dev/null)" = "$sha" ]; then pull "$n" "it conflicts with main"
      else echo "$sha" >"$state/dirty-$n"; log "#$n: a conflict, or Gitea still checking: pulled if the next round says so too"; fi
      continue
    fi
    # A BEHIND PR cannot merge: its checks are levelling's business, so they neither block nor count.
    if [ "$mss" = BEHIND ]; then behind+="$n"$'\n'; continue; fi
    # Checks that cannot be read say nothing about the PR: it counts as in flight, and is asked again next round.
    if ! buckets=$("$forge" pr checks "$n" --json bucket -q '.[].bucket' 2>"$state/checks.err") && ! grep -q 'no checks reported' "$state/checks.err"; then
      unreadable "$n" checks "cannot read its checks: $(paste -sd ' ' "$state/checks.err")"
      in_flight=1
      continue
    fi
    works "$n" checks
    buckets=$(sort <<<"$buckets" | uniq -c)
    failing=$(awk '$2=="fail"||$2=="cancel"{s+=$1} END{print s+0}' <<<"$buckets")
    pending=$(awk '$2=="pending"{s+=$1} END{print s+0}' <<<"$buckets")
    if [ "$failing" -gt 0 ]; then
      ci[$n]=failing
      if [ -e "$state/rerun-$sha" ]; then
        pull "$n" "$failing check(s) failed again after one rerun on ${sha:0:7}"
      else
        touch "$state/rerun-$sha"
        "$forge" run list --commit "$sha" --json databaseId,conclusion \
          -q '.[] | select(.conclusion == "failure" or .conclusion == "cancelled") | .databaseId' |
          while read -r id; do "$forge" run rerun "$id" --failed >/dev/null 2>&1; done
        log "#$n: $failing check(s) failed on ${sha:0:7}, rerunning the failed jobs once"
        ci[$n]=running
        in_flight=1
      fi
      continue
    fi
    if [ "$pending" -gt 0 ]; then ci[$n]=running; else ci[$n]=passing; fi
    case $mss in
      BLOCKED | UNSTABLE)
        if [ "$pending" -gt 0 ]; then in_flight=1; rm -f "$state/green-blocked-$n"
        else
          c=$(($(cat "$state/green-blocked-$n" 2>/dev/null || echo 0) + 1))
          echo "$c" >"$state/green-blocked-$n"
          if [ "$c" -ge 3 ]; then pull "$n" "blocked with no check failing or running (review or open threads?)"
          else in_flight=1; fi
        fi ;;
      *) in_flight=1 ;; # CLEAN, HAS_HOOKS, UNKNOWN: merging or still computing
    esac
  done <<<"$queued"

  next=$(sort -n <<<"$behind" | sed '/^$/d' | head -1)
  if [ "$in_flight" -eq 0 ] && [ -n "$next" ]; then
    "$forge" pr update-branch "$next" >/dev/null 2>&1 && log "brought #$next level with main"
  fi
  log "queue: $(echo $queued | awk '{for(i=1;i<=NF;i+=3) printf "#%s %s ", $i, $(i+1)}')"
  flush_outbox
  write_status true
  check_waits
  run_gates

  [ "$once" -eq 1 ] && exit 0
  [ $SECONDS -ge $end ] && { log "stopping after ${hours}h"; exit 0; }
  [ "$stop" = 1 ] && exit 0
  sleep "$interval" & sleeper=$!
  wait "$sleeper"
  [ "$stop" = 1 ] && exit 0
  sleeper=''
done
