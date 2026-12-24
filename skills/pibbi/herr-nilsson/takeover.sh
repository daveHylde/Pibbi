#!/bin/bash
# takeover.sh: the one-time move of a live run off the old org, where lille-gubben-<repo> ran the sessions and wrote
# the single board JSON. herr-nilsson's Start runs it; on a fresh run it prints nothing and does nothing. Remove it
# once no run predates #333.
#
#   takeover.sh <herr-nilsson agent> <board base> [--wait <s>]
#
# <board base> is `<agent dir>/herr-nilsson/<owner_repo>`, the ledger's path without `.md`. It runs when
# `herdr agent list` shows lille-gubben-<repo> or `<board base>.nilsson.json` (the old board JSON) exists:
#   1. Mails lille-gubben to finish, waits until it settles (--wait seconds, default 600), and closes its pane.
#   2. Splits the old board JSON into `<board base>.decisions.json` (merge_mode, waiting, upcoming, plan; the role-less
#      kids as `adopted`) and `<board base>.sessions.json` (the implementation and spec kids, plus any live
#      spec<n>-owner agent in herr-nilsson's workspace; `owners` without lille-gubben's, which fall to herr-nilsson).
#      A board file that already exists is kept. The old JSON moves to `<board base>.nilsson.json.pre-takeover`, a copy
#      of the old ledger to `<board base>.pre-takeover.md`.
#   3. Prompts each live implementation session once to report to herr-nilsson (`started by herr-nilsson-<repo>`),
#      claim its inbox and run the ready gate itself; each live adopted session gets the Roll call prompt. Who was
#      prompted is kept in `<board base>.takeover`, so a second run prompts nobody twice.
# Exit 1: herdr or a file could not be read or written; exit 2: bad arguments. Test seam: herdr comes from PATH.
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
mail=$here/mail.sh
gate=$(cd "$here/../merge-train" && pwd)/ready-gate.sh
brief=$(cd "$here/../../.." && pwd)/prompts/implement-spec.md

usage() {
  sed -n '6p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

[ $# -ge 2 ] || usage
me=$1 base=$2 wait=600
shift 2
case $me in herr-nilsson-?*) ;; *) usage ;; esac
while [ $# -gt 0 ]; do
  case $1 in
    --wait) [ $# -ge 2 ] && [[ $2 =~ ^[1-9][0-9]*$ ]] || usage; wait=$2; shift 2 ;;
    *) usage ;;
  esac
done
old=lille-gubben-${me#herr-nilsson-}
board=$base.nilsson.json decisions=$base.decisions.json sessions=$base.sessions.json prompted=$base.takeover

say() { printf 'takeover: %s\n' "$*"; }
die() { echo "takeover: $*" >&2; exit 1; }

agents=$(herdr agent list 2>&1) || die "herdr agent list: $agents"
pane=$(jq -r --arg n "$old" '[.result.agents[] | select(.name == $n) | .pane_id][0] // empty' <<<"$agents") || die "herdr agent list: not JSON"
[ -n "$pane" ] || [ -f "$board" ] || exit 0

# 1. The old orchestrator finishes, then its pane goes.
if [ -n "$pane" ]; then
  "$mail" send "$old" "from $me: takeover: $me now runs this repo alone and $old is retired. Finish the step you are on, write the ledger and the board JSON one last time, then stop: start nothing, mail and prompt no one. Reply nothing." >/dev/null ||
    say "could not mail $old; closing it anyway"
  herdr agent wait "$old" --until working --timeout 30000 >/dev/null 2>&1 # the mail wakes it
  herdr agent wait "$old" --timeout $((wait * 1000)) >/dev/null 2>&1 || say "$old did not settle within ${wait}s; closing it anyway"
  herdr pane close "$pane" >/dev/null 2>&1 || say "could not close $old's pane $pane; close it by hand"
  say "told $old to finish and closed its pane $pane"
fi

# 2. The split, one writer per file.
now=$(date -u +%FT%TZ)
if [ -f "$board" ]; then
  doc=$(jq -c . "$board" 2>&1) || die "$board: $doc"
else
  doc='{}'
fi
ws=$(jq -r --arg me "$me" --arg old "$old" '[.result.agents[] | select(.name == $me or .name == $old) | .workspace_id][0] // empty' <<<"$agents")
live=$(jq -c --arg ws "$ws" '[.result.agents[] | select(.workspace_id == $ws) | .name // empty]' <<<"$agents")
# Under the lock every writer of the decisions file holds (tingfinn README, Board commands).
exec 8>"$decisions.lock" && flock 8 || die "could not lock $decisions"
if [ -e "$decisions" ]; then
  say "kept $decisions as it is"
else
  jq --arg me "$me" --arg old "$old" --arg at "$now" '
    {version: 1, repo: (.repo // ""), updated_at: $at}
    + (if .merge_mode then {merge_mode} else {} end)
    + {waiting: [(.waiting // [])[] | if .tab == $old then .tab = $me else . end],
       upcoming: (.upcoming // []), plan: (.plan // []),
       adopted: [(.kids // [])[] | select(.role == null) | .inbox //= .name]}' <<<"$doc" >"$decisions.tmp.$$" &&
    mv "$decisions.tmp.$$" "$decisions" || die "could not write $decisions"
  say "wrote $decisions"
fi
exec 8>&-
if [ -e "$sessions" ]; then
  say "kept $sessions as it is"
else
  jq --argjson live "$live" --arg at "$now" '
    [(.kids // [])[] | select(.role == "implementation" or .role == "spec")
      | if .role == "implementation" then .inbox //= .name else . end] as $kids
    | {version: 1, repo: (.repo // ""), updated_at: $at,
       kids: ($kids + [$live[] | select(test("^spec[0-9]+-owner$")) | . as $n | select([$kids[].name] | index($n) | not)
         | {name: ., role: "implementation", issue: (ltrimstr("spec") | rtrimstr("-owner") | tonumber), inbox: ., state: "working"}]),
       owners: ((.owners // {}) | with_entries(select(.value | test("^lille-gubben(-|$)") | not)))}' <<<"$doc" >"$sessions.tmp.$$" &&
    mv "$sessions.tmp.$$" "$sessions" || die "could not write $sessions"
  say "wrote $sessions"
fi
if [ -f "$board" ]; then
  [ -f "$base.md" ] && [ ! -e "$base.pre-takeover.md" ] && cp "$base.md" "$base.pre-takeover.md"
  mv "$board" "$board.pre-takeover" || die "could not move $board aside"
  say "moved the old board JSON to $board.pre-takeover"
fi

# 3. Each live session reports to herr-nilsson from now on, told once.
touch "$prompted" || die "could not write $prompted"
impl=$(jq -r --argjson live "$live" '.kids[] | select(.role == "implementation") | .name | select(IN($live[]))' "$sessions")
adopted=$(jq -r --argjson live "$live" '(.adopted // [])[] | .name | select(IN($live[]))' "$decisions")
for name in $impl; do
  grep -qxF "$name" "$prompted" && continue
  herdr agent prompt "$name" "From $me: $old is retired; from now on treat yourself as started by $me, your report target. First run $mail claim $name, your inbox: code and $me mail you there. Then read the bullets from **Started for herr-nilsson** on in $brief and follow them in place of every $old line in your kickoff: mail $me only decide:, waiting:, stuck:, done: and progress: <one line> (a ticket landed, its PR merged or its plan changed, nothing smaller) with $mail send $me 'from $name: …'; decide: is for what $me can settle; a question gets an id (q<n>) its answer names; withdraw q<n>: <reason> takes one back, neither a yes nor a no, and keys sent to another pane never close one; a withdraw i<n>: <reason> mail takes back an instruction: do not start it, stop it if under way, mail progress: if part is done, and what it replaced does not come back; of two conflicting instructions the newest applies, else both do, and if you had done part of the old one say so in a progress: mail; and a decision that is the user's you open yourself as a card (ask_user_question) in your own tab, mailing waiting: first; never notify the user. When your PR is green, run $gate <pr> yourself instead of reporting ready; the train mails you merged #N or pulled #N, and you own the PR through merge, worktree removal, closing your tab and done:. In a handoff brief, keep \`started by $me\` in place of \`started by $old\`. Reply nothing; carry on." >/dev/null 2>&1 ||
    { say "could not prompt $name; prompt it by hand"; continue; }
  echo "$name" >>"$prompted"
  say "re-pointed implementation session $name"
done
for name in $adopted; do
  grep -qxF "$name" "$prompted" && continue
  herdr agent prompt "$name" "From $me: you now report to $me. First run $mail claim $name, your inbox; mail herr-nilsson only decide:, waiting:, stuck:, done: and progress: <one line> (a ticket landed, its PR merged or its plan changed, nothing smaller) with $mail send $me 'from $name: …'; decide: is for what $me can settle; a question gets an id (q<n>) its answer names; withdraw q<n>: <reason> takes one back, neither a yes nor a no, and keys sent to another pane never close one; a withdraw i<n>: <reason> mail takes back an instruction: do not start it, stop it if under way, mail progress: if part is done, and what it replaced does not come back; of two conflicting instructions the newest applies, else both do, and if you had done part of the old one say so in a progress: mail; and a decision that is the user's you open yourself as a card (ask_user_question) in your own tab, mailing waiting: first; never notify the user. When your PR is ready, run $gate <pr> instead of merging; the train mails you merged #N or pulled #N. Reply nothing; carry on." >/dev/null 2>&1 ||
    { say "could not prompt $name; prompt it by hand"; continue; }
  echo "$name" >>"$prompted"
  say "re-pointed adopted session $name"
done
say "next: the dispatcher starts nothing new in this repo the user has not approved: show them dispatch.sh --list and run dispatch.sh --approve <n>… only on their yes"
