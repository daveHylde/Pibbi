#!/usr/bin/env bash
# Merge train for a GitHub repo whose main requires branches up to date and has no merge queue.
# Lands the open PRs that have auto-merge on, one at a time: brings the oldest BEHIND one level with
# main only while no other queued PR has CI running, so each merges on its own green run.
#   merge-train.sh [--notify <herdr agent>] [--interval <s>] [--hours <h>] [--once]
# Run from the repo's checkout. Writes one log line per round to stdout.
# A PR is pulled from the train (auto-merge off) and reported when it:
#   - fails a check twice on one head commit level with main (the first failure reruns the failed jobs once);
#   - conflicts with main (DIRTY);
#   - stays BLOCKED with no check failing or running for 3 rounds (review or threads open).
# Reports (pulled, merged) go to --notify through `herdr agent prompt`; one that fails (agent busy
# with its user) is retried next round. Without --notify they are only logged.
set -uo pipefail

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

repo=$(gh repo view --json nameWithOwner -q .nameWithOwner) || { echo "not a GitHub repo checkout" >&2; exit 2; }
state="${XDG_STATE_HOME:-$HOME/.local/state}/merge-train/${repo//\//_}"
mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9 || { echo "a train already runs for $repo" >&2; exit 3; }

log() { echo "$(date +%T) $*"; }

report() {
  log "$*"
  [ -n "$notify" ] && printf '%s\n' "from merge-train ($repo): $*" >>"$state/outbox"
}

flush_outbox() {
  [ -n "$notify" ] && [ -s "$state/outbox" ] || return 0
  local msg rest=()
  while IFS= read -r msg; do
    herdr agent prompt "$notify" "$msg" >/dev/null 2>&1 || rest+=("$msg")
  done <"$state/outbox"
  if [ ${#rest[@]} -gt 0 ]; then printf '%s\n' "${rest[@]}" >"$state/outbox"; else : >"$state/outbox"; fi
}

pull() { # pull N REASON
  gh pr merge "$1" --disable-auto >/dev/null 2>&1
  rm -f "$state/green-blocked-$1"
  report "pulled #$1 from the train: $2. Auto-merge is off; queue it again once fixed."
}

end=$((SECONDS + hours * 3600))
touch "$state/tracked"
while :; do
  queued=$(gh pr list --state open --limit 100 --json number,autoMergeRequest,mergeStateStatus,headRefOid \
    -q '.[] | select(.autoMergeRequest != null) | "\(.number) \(.mergeStateStatus) \(.headRefOid)"')

  # Tracked PRs that left the queue: merged, closed, or auto-merge turned off by someone.
  while read -r n; do
    [ -z "$n" ] && continue
    grep -q "^$n " <<<"$queued" && continue
    st=$(gh pr view "$n" --json state -q .state 2>/dev/null)
    [ "$st" = MERGED ] && report "merged #$n."
    sed -i "/^$n\$/d" "$state/tracked"
  done <"$state/tracked"

  in_flight=0 behind=""
  while read -r n mss sha; do
    [ -z "$n" ] && continue
    grep -qx "$n" "$state/tracked" || echo "$n" >>"$state/tracked"
    if [ "$mss" = DIRTY ]; then pull "$n" "it conflicts with main"; continue; fi
    # A BEHIND PR cannot merge: its checks are levelling's business, so they neither block nor count.
    if [ "$mss" = BEHIND ]; then behind+="$n"$'\n'; continue; fi
    buckets=$(gh pr checks "$n" --json bucket -q '.[].bucket' 2>/dev/null | sort | uniq -c)
    failing=$(awk '$2=="fail"||$2=="cancel"{s+=$1} END{print s+0}' <<<"$buckets")
    pending=$(awk '$2=="pending"{s+=$1} END{print s+0}' <<<"$buckets")
    if [ "$failing" -gt 0 ]; then
      if [ -e "$state/rerun-$sha" ]; then
        pull "$n" "$failing check(s) failed again after one rerun on ${sha:0:7}"
      else
        touch "$state/rerun-$sha"
        gh run list --commit "$sha" --json databaseId,conclusion \
          -q '.[] | select(.conclusion == "failure" or .conclusion == "cancelled") | .databaseId' |
          while read -r id; do gh run rerun "$id" --failed >/dev/null 2>&1; done
        log "#$n: $failing check(s) failed on ${sha:0:7}, rerunning the failed jobs once"
        in_flight=1
      fi
      continue
    fi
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
    gh pr update-branch "$next" >/dev/null 2>&1 && log "brought #$next level with main"
  fi
  log "queue: $(echo $queued | awk '{for(i=1;i<=NF;i+=3) printf "#%s %s ", $i, $(i+1)}')"
  flush_outbox

  [ "$once" -eq 1 ] && exit 0
  [ $SECONDS -ge $end ] && { log "stopping after ${hours}h"; exit 0; }
  sleep "$interval"
done
