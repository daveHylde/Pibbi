#!/usr/bin/env bash
# Merge train for a repo, on GitHub or Gitea, whose main requires branches up to date and has no merge queue.
# Lands the open PRs that have auto-merge on, one at a time: brings the oldest BEHIND one level with
# main only while no other queued PR has CI running, so each merges on its own green run.
#   merge-train.sh [--interval <s>] [--hours <h>] [--once]
# Run from the repo's checkout. Writes one log line per round to stdout.
# A PR is pulled from the train (auto-merge off) and reported when it:
#   - fails a check twice on one head commit level with main (the first failure reruns the failed jobs once);
#   - conflicts with main (DIRTY; on Gitea, which also says so while it is still checking, DIRTY two rounds in a row
#     on one head);
#   - stays BLOCKED with no check failing or running for 3 rounds (review or threads open);
#   - is labelled needs-human: a human verifies it first, then the label comes off;
#   - is labelled on-hold or merge-later: it may not merge until the label comes off;
#   - is a draft: it is not finished.
# Pulled and merged PRs are lines in that log, and status.json's last_pulled and last_merged.
# The train writes its state to status.json in the state dir at start, after each round and on exit
# (schema in SKILL.md).
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/pr-lib.sh"

interval=60 hours=12 once=0
while [ $# -gt 0 ]; do
  case $1 in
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
# -w: merge-check.sh probes this lock for an instant, which must not stop a train from starting.
flock -w 2 9 || { echo "a train already runs for $repo" >&2; exit 3; }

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
    --argjson prs "$shown" --arg cis "$cis" --arg pulls "${!pulled[*]}" \
    --argjson lm "$last_merged" --argjson lp "$last_pulled" '
    ($cis | split("\n") | map(select(. != "") | split(" ") | {(.[0]): .[1]}) | add // {}) as $ci
    | ($pulls | split(" ")) as $gone
    | [ $prs[] | select(.autoMergeRequest != null) | (.number | tostring) as $n | select($gone | index($n) | not)
        | {pr: .number, title, merge_state: .mergeStateStatus, ci: ($ci[$n] // "")} ]
    | sort_by([.merge_state == "BEHIND", .pr]) as $q
    | {version: 1, repo: $repo, updated_at: (now | todate), running: $running, pid: $pid,
       started_at: $started, stops_at: $stops, queue: $q, next: ($q[0].pr // 0),
       last_merged: $lm, last_pulled: $lp}' >"$state/status.json.tmp" && mv "$state/status.json.tmp" "$state/status.json"
}
trap 'write_status false' EXIT
write_status true

# fails N WHAT WHY: log and count a round in which WHAT of PR N failed; exit 0 in the fifth in a row, when it is to be
# reported. works N WHAT ends the row.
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
  log "#$1 could not be read for 5 rounds, which holds up the PRs behind it: $3. The train keeps trying."
}

pull() { # pull N REASON [UNTIL]: UNTIL ends the line's "queue it again once …" (default: fixed)
  "$forge" pr merge "$1" --disable-auto >/dev/null 2>&1
  rm -f "$state/green-blocked-$1" "$state/dirty-$1"
  pulled[$1]=1
  last_pulled=$(jq -nc --argjson pr "$1" --arg at "$(now)" --arg reason "$2" '{pr: $pr, at: $at, reason: $reason}')
  log "pulled #$1 from the train: $2. Auto-merge is off; queue it again once ${3:-fixed}."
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
  if prs=$("$forge" pr list --state open --limit 100 --json number,title,autoMergeRequest,headRefOid,headRefName,labels,isDraft,isCrossRepository); then
    # A list does not say whether each can merge: the queued ones are asked, one at a time. No answer is UNKNOWN,
    # and one that cannot be asked is left alone this round.
    states="" unread=()
    for n in $(jq -r '.[] | select(.autoMergeRequest != null) | .number' <<<"$prs"); do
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
  parked=$(jq -r '.[] | select(.autoMergeRequest != null) | . as $p | [.labels[]?.name | ascii_downcase | select(. == "on-hold" or . == "merge-later")] | select(length > 0) | "\($p.number) \(join(", "))"' <<<"$prs")
  drafts=$(jq -r '.[] | select(.autoMergeRequest != null and .isDraft) | .number' <<<"$prs")
  ci=() pulled=()

  # Tracked PRs that left the queue: merged, closed, or auto-merge turned off by someone.
  while read -r n; do
    [ -z "$n" ] && continue
    grep -q "^$n " <<<"$queued" && continue
    st=$("$forge" pr view "$n" --json state -q .state 2>/dev/null)
    [ -n "${st:-}" ] || continue # forge failed: ask again next round
    if [ "$st" = MERGED ]; then
      log "merged #$n."
      last_merged=$(jq -nc --argjson pr "$n" --arg at "$(now)" '{pr: $pr, at: $at}')
    elif [ "$listed" = 0 ]; then
      continue # without the list, an open PR may still be queued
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
    why=$(sed -n "s/^$n //p" <<<"$parked")
    if [ -n "$why" ]; then pull "$n" "it is labelled $why: it may not merge yet" "the label is off"; continue; fi
    if grep -qx "$n" <<<"$drafts"; then pull "$n" "it is a draft" "ready"; continue; fi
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
  write_status true

  [ "$once" -eq 1 ] && exit 0
  [ $SECONDS -ge $end ] && { log "stopping after ${hours}h"; exit 0; }
  sleep "$interval"
done
