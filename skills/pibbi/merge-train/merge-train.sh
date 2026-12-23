#!/usr/bin/env bash
# Merge train for a repo, on GitHub or Gitea, whose main requires branches up to date and has no merge queue.
# Lands the open PRs that have auto-merge on, one at a time: brings the oldest BEHIND one level with
# main only while no other queued PR has CI running, so each merges on its own green run.
#   merge-train.sh [--notify <herdr agent>] [--interval <s>] [--hours <h>] [--once]
# Run from the repo's checkout. Writes one log line per round to stdout.
# A PR is pulled from the train (auto-merge off) and reported when it:
#   - fails a check twice on one head commit level with main (the first failure reruns the failed jobs once);
#   - conflicts with main (DIRTY);
#   - stays BLOCKED with no check failing or running for 3 rounds (review or threads open);
#   - is labelled needs-human: a human verifies it in a verify wizard first, then the label comes off.
# Reports (pulled #N, merged #N) go to the PR's owner, read from the board files in
# ${PI_CODING_AGENT_DIR:-~/.pi/agent}/herr-nilsson/<owner_repo>.{sessions,decisions}.json: the sessions file's
# owners entry (one naming herr-nilsson only after the sessions below), then its kid with that pr or the PR's head
# branch, then the decisions file's adopted session with that pr (a kid's or adopted session's inbox when it has claimed one, else its agent name); on none, the first
# spec<n>-owner that has claimed its inbox, <n> being the number in the PR's branch (`<n>-…`), that issue's parent, an
# issue it closes or that one's parent (this repo's issues only: pr-lib.sh, work_issues); a PR with no owner goes to --notify, else to herr-nilsson-<repo>. They are sent through herr-nilsson's
# mail.sh: into the receiver's inbox when it has claimed one, else through `herdr agent prompt`. One that fails
# (agent busy with its user) is retried next round.
# A PR the ready gate left waiting on a merge order (waiting-<pr> in the state dir) is checked again at the end of each
# round with order.sh: once it has nothing left to wait for its owner is told `your turn #N`, and the note goes, as it
# does for a merged or closed PR. Each successful check freshens the note; a failing one is logged once per error.
# A note the ready gate removed during the check stays removed, with no report.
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
state="${XDG_STATE_HOME:-$HOME/.local/state}/merge-train/${repo//\//_}"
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
board="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson/${repo//\//_}"
mailroot="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/mail"
owner() { # owner N [BRANCH]: the session that owns PR N (head BRANCH) on the board, else --notify, else herr-nilsson
  local who name box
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
      issues=$(work_issues "$1" "${2:-}" 2>"$state/issues.err") || log "cannot look up #$1's issues: $(paste -sd ' ' "$state/issues.err")" >&2
      issues=${issues#"$1"}
    fi
    for n in $issues; do
      [ -f "$mailroot/spec$n-owner/pane" ] && { name=spec$n-owner; break; }
    done
  fi
  [ "$name" = herr-nilsson ] && name=$nilsson
  echo "${name:-${notify:-$nilsson}}"
}

report() { # report N TEXT [BRANCH]: log it and queue it for PR N's owner
  log "$2"
  printf '%s\t%s\n' "$(owner "$1" "${3:-}")" "from merge-train ($repo): $2" >>"$state/outbox"
}

flush_outbox() {
  [ -s "$state/outbox" ] || return 0
  local to msg rest=()
  while IFS=$'\t' read -r to msg; do
    [ -n "$msg" ] || { msg=$to to=${notify:-$nilsson}; } # a line an older train queued, without its receiver
    MAIL_FROM_CODE=1 bash "$mail" send "$to" "$msg" >/dev/null 2>&1 || rest+=("$to"$'\t'"$msg")
  done <"$state/outbox"
  if [ ${#rest[@]} -gt 0 ]; then printf '%s\n' "${rest[@]}" >"$state/outbox"; else : >"$state/outbox"; fi
}

pull() { # pull N REASON [UNTIL]: UNTIL ends the report's "queue it again once …" (default: fixed)
  "$forge" pr merge "$1" --disable-auto >/dev/null 2>&1
  rm -f "$state/green-blocked-$1"
  pulled[$1]=1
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
      report "$n" "your turn #$n: nothing is left to wait for; run the ready gate again." "$branch"
      told=1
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
  if prs=$("$forge" pr list --state open --limit 100 --json number,title,autoMergeRequest,headRefOid,headRefName,labels); then
    # A list does not say whether each can merge: the queued ones are asked, one at a time. No answer is UNKNOWN,
    # and one that cannot be asked is left alone this round.
    states="" unread=()
    for n in $(jq -r '.[] | select(.autoMergeRequest != null) | .number' <<<"$prs"); do
      if ! mss=$("$forge" pr view "$n" --json mergeStateStatus -q .mergeStateStatus 2>"$state/view.err"); then
        log "#$n: cannot read its merge state: $(paste -sd ' ' "$state/view.err")"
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
    { read -r st; read -r branch; } < <("$forge" pr view "$n" --json state,headRefName -q '.state, (.headRefName // "")' 2>/dev/null)
    [ -n "${st:-}" ] || continue # forge failed: ask again next round
    if [ "$st" = MERGED ]; then
      report "$n" "merged #$n." "${branch:-}"
      last_merged=$(jq -nc --argjson pr "$n" --arg at "$(now)" '{pr: $pr, at: $at}')
    elif [ "$listed" = 0 ]; then
      continue # without the list, an open PR may still be queued
    fi
    sed -i "/^$n\$/d" "$state/tracked"
  done <"$state/tracked"

  in_flight=0 behind=""
  while read -r n mss sha; do
    [ -z "$n" ] && continue
    grep -qx "$n" "$state/tracked" || echo "$n" >>"$state/tracked"
    if grep -qx "$n" <<<"$held"; then pull "$n" "it is labelled needs-human: a human verifies it first" "approved"; continue; fi
    if [ -n "${unread[$n]:-}" ]; then in_flight=1; continue; fi
    if [ "$mss" = DIRTY ]; then pull "$n" "it conflicts with main"; continue; fi
    # A BEHIND PR cannot merge: its checks are levelling's business, so they neither block nor count.
    if [ "$mss" = BEHIND ]; then behind+="$n"$'\n'; continue; fi
    # Checks that cannot be read say nothing about the PR: it counts as in flight, and is asked again next round.
    if ! buckets=$("$forge" pr checks "$n" --json bucket -q '.[].bucket' 2>"$state/checks.err") && ! grep -q 'no checks reported' "$state/checks.err"; then
      log "#$n: cannot read its checks: $(paste -sd ' ' "$state/checks.err")"
      in_flight=1
      continue
    fi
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

  [ "$once" -eq 1 ] && exit 0
  [ $SECONDS -ge $end ] && { log "stopping after ${hours}h"; exit 0; }
  [ "$stop" = 1 ] && exit 0
  sleep "$interval" & sleeper=$!
  wait "$sleeper"
  [ "$stop" = 1 ] && exit 0
  sleeper=''
done
