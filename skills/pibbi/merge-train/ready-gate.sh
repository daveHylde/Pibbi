#!/usr/bin/env bash
# Ready gate: decides what happens to a PR its author reports ready, without a model.
#   ready-gate.sh [--yes | --approved <change> | --for <head> <owner>] <pr>
# Run from the repo's checkout. --yes is the user's override of the merge mode, of a hold and of a merge order (tingfinn's `e`);
# it never passes needs-human or a PR that is not ready (a conflict, a draft included). --approved is the user's approval in a verify round, <change> the id that round's
# `verify` line gave: it answers the merge mode's question, never a hold or a merge order, and is kept in the train's state dir. A PR that is
# another change by then, or later, gets needs-human back. --for is the merge train's run on <owner>'s behalf, for the head
# it saw green: a PR with another head, or labelled merge-later, is not ready, `unread` is about <owner>'s inbox, whose mail stays there, and
# `decide` is asked in <owner>'s name, so that the answer goes to it (herr-nilsson-<repo> asks in no name).
# An outcome that needs no second look at this head is noted as `<head> <outcome>` in gated-<pr> in the train's state dir:
# the train then leaves that head alone. One stdout line, its first word the outcome, and an exit code:
#   0 queued #N      ready, the mode allows it: `forge pr merge <N> --squash --auto` ran for the head whose CI is green, with a message that skips no CI; in a repo with auto-merge off
#                    that merged it at once, and the line says so
#   1 not-ready #N   lists the failing, pending or missing CI runs (ci-green.sh), the unresolved thread count, a
#                    conflict with the base branch, that it is a draft, and, with auto-merge off in the repo, any
#                    other merge state that keeps it from merging at once
#                    (a branch rule's block is named only when nothing else is missing)
#   3 decide #N      mailed herr-nilsson-<repo> `decide q<n>: merge #N? …`: mode none, or safe-only and a risky path
#   4 verify #N      the PR, an issue it closes or its spec issue (branch spec/<n>-…) has needs-human, or just got it back:
#                    run the verify round; nothing is queued, whatever the mode. A closed issue is read in its own repo;
#                    <n> is looked up in the PR's repo, only when no closed issue has that number
#   5 held #N        it touches a path a `- hold: <path globs> <reason>` line in herr-nilsson's standing orders names;
#                    nothing is queued, whatever the mode
#   6 waiting #N     an `- order:` line puts it after a PR that can still land and shares a file or a live system with it
#                    (order.sh); nothing is queued, whatever the mode, and the wait is noted in the train's state dir,
#                    where the merge train rechecks it. A later run drops the note when it queues the PR or, without
#                    --yes, ends in another outcome; a failed run and a --yes run that does not queue keep it
#   7 unread #N      it had to ask, and the sender's mailboxes hold unread mail (mail.sh, Unread mail): nothing is
#                    queued or asked. The line ends with the command that reads that mail; then run the gate again
#   2                bad arguments, or forge, the queue or the mail failed, or the standing orders cannot be read
# The merge mode is merge_mode.mode in <agent dir>/herr-nilsson/<owner_repo>.decisions.json (<agent dir> is
# ${PI_CODING_AGENT_DIR:-~/.pi/agent}); no file or no mode reads as none. safe-only's risky paths are built in
# (risky below); deleted public API is not detected. <owner_repo> here and in the train's state dir is what `forge repo key`
# prints: a Gitea repo's has its host before it.
# The standing orders are <owner_repo>.orders.md beside it. A hold's globs are its leading words with a `/`, `*` or inner
# `.`; `*` crosses `/`, and a directory covers what is in it. A hold with no such word holds every PR.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/pr-lib.sh"
mail="$here/../herr-nilsson/mail.sh"

usage() { echo "usage: ready-gate.sh [--yes | --approved <change> | --for <head> <owner>] <pr>" >&2; exit 2; }
yes=0 approved="" pr="" for_head="" owner="" head=""
while [ $# -gt 0 ]; do
  case $1 in
    --yes) yes=1 ;;
    --approved) [[ ${2:-} =~ ^[0-9a-f]{12}$ ]] || usage; approved=$2; shift ;;
    --for) [ -n "${2:-}" ] && [ -n "${3:-}" ] || usage; for_head=$2 owner=$3; shift 2 ;;
    [0-9]*) [ -z "$pr" ] || usage; pr=$1 ;;
    *) usage ;;
  esac
  shift
done
[ -n "$pr" ] || usage
[ -z "$owner" ] || [ "$yes$approved" = 0 ] || usage

# risky PATH: exit 0 when safe-only must ask about a PR touching PATH. The verify gate's strict paths (STRICT_GLOBS in
# extensions/verify-gate/lib.ts) are these without manifests and lockfiles; a test holds the two together.
risky() {
  case $1 in
    *[Mm]igrat*) ;;                                                                     # migrations
    .github/*|.gitlab-ci.yml|.circleci/*|.buildkite/*|*azure-pipelines*|*Jenkinsfile) ;; # CI config
    *infra/*|*deploy*|*Deploy*|*terraform/*|*.tf|*.tfvars|*.bicep|*k8s/*|*helm/*|*charts/*|*Dockerfile*|*docker-compose*|*compose.yml|*compose.yaml) ;; # infra/deploy
    *package.json|*package-lock.json|*yarn.lock|*pnpm-lock.yaml|*bun.lock|*bun.lockb|*go.mod|*go.sum|*Cargo.toml|*Cargo.lock) ;; # manifests, lockfiles
    *requirements*.txt|*pyproject.toml|*poetry.lock|*uv.lock|*Pipfile*|*Gemfile*|*.csproj|*.fsproj|*packages.lock.json) ;;
    *Directory.Packages.props|*Directory.Build.props|*[Nn]u[Gg]et.config|*pom.xml|*build.gradle*|*composer.json|*composer.lock|*flake.lock) ;;
    *[Aa]uth*|*[Ss]ecret*|*[Cc]redential*|*[Pp]assword*|*.env|*.env.*|*.pem|*.key) ;;    # auth, secrets
    *) return 1 ;;
  esac
}

# change_of: a hash of the PR's diff without its line numbers: new work changes it; merging the base branch does so only
# when that touched the lines around the PR's own.
# A binary file, and on GitHub a very large one, comes with no patch: that file's blob counts instead.
change_of() {
  listable "$pr" "$(jq -r '.changedFiles // 0' <<<"$view")"
  "$forge" api --paginate "repos/$repo/pulls/$pr/files?per_page=100" --jq '.[] | [.filename, .previous_filename, .status,
    (if .patch then [.patch | split("\n")[] | select(startswith("@@") | not)] else .sha end)] | tojson' | sha256sum | cut -c1-12
}

repo=$("$forge" repo view --json nameWithOwner -q .nameWithOwner) && [ -n "$repo" ] || { echo "not a GitHub or Gitea repo checkout" >&2; exit 2; }
key=$("$forge" repo key "$repo") && [ -n "$key" ] || { echo "cannot work out what $repo's files are named by" >&2; exit 2; }
state="${XDG_STATE_HOME:-$HOME/.local/state}/merge-train/$key"
# seen: an outcome that makes an earlier noted merge-order wait obsolete. A --yes run that does not queue is the user's,
# so the owner, who has not seen it, keeps the note.
seen() { [ $yes = 1 ] || rm -f "$state/waiting-$pr"; }
# gated OUTCOME: the train need not run the gate on this head again. A --yes run that does not queue says nothing about
# what the owner has seen.
gated() {
  [ $yes = 0 ] || [ "$1" = queued ] || return 0
  { mkdir -p "$state" && echo "$head $1" >"$state/gated-$pr"; } || { echo "cannot note #$pr's outcome" >&2; return 1; }
}
# gh writes a usage hint on stderr when an agent calls `gh pr view`: its stderr is shown only when it fails.
errors=$(mktemp) || exit 2
trap 'rm -f "$errors"' EXIT
read_view() {
  view=$("$forge" pr view "$pr" --json title,url,headRefName,baseRefName,isDraft,mergeable,mergeStateStatus,labels,changedFiles 2>"$errors") ||
    { cat "$errors" >&2; echo "cannot read #$pr" >&2; exit 2; }
}
read_view

# An approval outlives this run, a hold, a red check and a pull from the train. The PR no longer being the approved change
# puts needs-human back, before anything can queue it.
approval=$state/approved-$pr
flagged=""
if [ -n "$approved" ] || [ -e "$approval" ]; then
  change=$(change_of) || { echo "cannot read #$pr's change" >&2; exit 2; }
  if [ "$change" = "${approved:-$(cat "$approval")}" ]; then
    approved=$change
    { mkdir -p "$state" && echo "$change" >"$approval"; } || { echo "cannot record #$pr's approval" >&2; exit 2; }
  else
    "$forge" pr edit "$pr" --add-label needs-human >/dev/null || { echo "cannot label #$pr needs-human" >&2; exit 2; }
    flagged="the PR (it is not the change the user approved)"
  fi
fi

# Ready: CI green (ci-green.sh's rule), no unresolved review thread, no conflict, not a draft, and, with auto-merge off,
# mergeable now.
# GitHub works out mergeability only once asked: UNKNOWN is read again.
for _ in 1 2 3; do
  [ "$(jq -r .mergeable <<<"$view")" = UNKNOWN ] || break
  sleep 2
  read_view
done
# null, as for a token that may not see the setting, counts as on
auto=$("$forge" api "repos/$repo" --jq .allow_auto_merge 2>"$errors") ||
  { cat "$errors" >&2; echo "cannot read whether $repo has auto-merge on" >&2; exit 2; }
missing=() again=0 # again: a reason that can pass with no work on the PR
ci=$("$here/ci-green.sh" "$pr" 2>&1)
case $? in
  0) head=${ci##*$'\n'} ;; # the commit judged: the merge takes no other
  2) echo "${ci//$'\n'/, }" >&2; exit 2 ;; # forge failed: no verdict on CI
  *) missing+=("CI: ${ci//$'\n'/, }") ;;
esac
if [ -n "$for_head" ] && [ -n "$head" ] && [ "$head" != "$for_head" ]; then
  missing+=("its head is now ${head:0:7}") again=1
fi
if [ -n "$for_head" ] && jq -e '[.labels[]?.name | ascii_downcase] | index("merge-later")' <<<"$view" >/dev/null; then
  missing+=("it is labelled merge-later") again=1
fi
open=$(open_threads "$pr") || exit 2
[ "$open" = 0 ] || missing+=("$open unresolved review threads")
read -r draft mergeable merge_state base < <(jq -r '"\(.isDraft) \(.mergeable) \(.mergeStateStatus) \(.baseRefName)"' <<<"$view")
conflict=0
[ "$mergeable" != CONFLICTING ] && [ "$merge_state" != DIRTY ] || conflict=1
[ $conflict = 0 ] || missing+=("it conflicts with $base: merge $base in, resolve, wait for green CI")
[ "$draft" != true ] || missing+=("it is a draft: run forge pr ready $pr")
# `forge pr merge --auto` merges at once only in these states, and otherwise turns auto-merge on, which the repo refuses.
if [ "$auto" = false ] && [ $conflict = 0 ] && [ "$draft" != true ]; then
  case $merge_state in
    CLEAN | HAS_HOOKS | UNSTABLE) ;;
    BEHIND) missing+=("it is behind $base and auto-merge is off in this repo, so the merge train cannot bring it level: merge $base in, wait for green CI") ;;
    BLOCKED) [ ${#missing[@]} -gt 0 ] || missing+=("a branch rule blocks it (e.g. a missing review), and with auto-merge off it cannot wait in the train") ;;
    *) missing+=("the forge has not said it can merge ($merge_state) and auto-merge is off in this repo: run the gate again") again=1 ;;
  esac
fi
if [ ${#missing[@]} -gt 0 ]; then
  msg=$(printf '%s; ' "${missing[@]}")
  seen
  # Red or running CI, or a draft: it can still become ready on this head.
  [ -z "$head" ] || [ "$draft" = true ] || [ $again = 1 ] || gated not-ready
  echo "not-ready #$pr: ${msg%; }"
  exit 1
fi

# needs-human on the PR, an issue it closes or its spec issue: the user verifies it first, whatever the mode.
[ -n "$flagged" ] || flagged=$(needs_human "$pr" "$view") || exit 2
if [ -n "$flagged" ]; then
  change=$(change_of) || { echo "cannot read #$pr's change" >&2; exit 2; }
  seen
  gated verify
  echo "verify #$pr: needs-human on $flagged; run your verify round on change $change, nothing was queued"
  exit 4
fi

board="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson/$key"
decisions=$board.decisions.json
if [ $yes = 0 ] && [ -e "$board.orders.md" ]; then
  holds=$(sed -nE 's/^[-*] *hold: */hold: /p' "$board.orders.md") || { echo "cannot read the standing orders" >&2; exit 2; }
  [ -z "$holds" ] || files=$(files_of "$pr" "$(jq -r '.changedFiles // 0' <<<"$view")") || exit 2
  while read -r hold; do
    if [ -n "$hold" ] && held_by "${hold#hold:}" "$files"; then
      kept=""
      [ -z "$approved" ] || kept="its approval is kept, "
      seen
      gated held
      echo "held #$pr: $hold; ${kept}nothing was queued"
      exit 5
    fi
  done <<<"$holds"
fi
if [ $yes = 0 ]; then
  wait=$("$here/order.sh" "$pr") || exit 2
  if [ -n "$wait" ]; then
    { mkdir -p "$state" && echo "$wait" >"$state/waiting-$pr"; } || { echo "cannot note #$pr's wait" >&2; exit 2; }
    rm -f "$state/gated-$pr" # an older outcome on this head would keep the train from it once its turn has come
    kept=""
    [ -z "$approved" ] || kept="its approval is kept, "
    echo "waiting #$pr: $wait; ${kept}nothing was queued"
    exit 6
  fi
fi
mode=$(jq -r '.merge_mode.mode // "none"' "$decisions" 2>/dev/null) || mode=none
ask=""
if [ $yes = 0 ] && [ -z "$approved" ]; then
  case $mode in
    all) ;;
    safe-only)
      files=$(files_of "$pr" "$(jq -r '.changedFiles // 0' <<<"$view")") || exit 2
      hits=$(while read -r f; do [ -n "$f" ] && risky "$f" && echo "$f"; done <<<"$files" | paste -sd ' ')
      [ -z "$hits" ] || ask="safe-only, it touches $hits"
      ;;
    *) ask="mode ${mode}" ;;
  esac
fi

if [ -n "$ask" ]; then
  name=$(tr '[:upper:]' '[:lower:]' <<<"${repo#*/}")
  title=$(jq -r .title <<<"$view") url=$(jq -r .url <<<"$view")
  question="decide: merge #$pr? $title $url: CI green, 0 unresolved threads; $ask"
  if [ -n "$owner" ] && [ "$owner" != "herr-nilsson-$name" ]; then
    box="${XDG_STATE_HOME:-$HOME/.local/state}/herr-nilsson/mail/$owner/new"
    if compgen -G "$box/*.msg" >/dev/null; then
      echo "unread #$pr: $owner has unread mail, which may be about it; nothing was queued or asked"
      exit 7
    fi
    question="from $owner: $question"
  fi
  # Noted first: a question whose note cannot be written would be asked again every round.
  gated decide || exit 2
  if [ -n "$owner" ]; then
    id=$(unset HERDR_PANE_ID; MAIL_FROM_CODE=1 "$mail" send "herr-nilsson-$name" "$question" 2>"$errors")
  else
    id=$("$mail" send "herr-nilsson-$name" "$question" 2>"$errors")
  fi
  case $? in
    0) ;;
    5) # not sent: its last line ends with the command that reads the unread mail
      rm -f "$state/gated-$pr"
      seen
      echo "unread #$pr: unread mail came first, so nothing was queued or asked; run this alone and read all it prints, then run the gate again: $(sed -n '$s/.*: //p' "$errors")"
      exit 7 ;;
    *) rm -f "$state/gated-$pr"; cat "$errors" >&2; echo "cannot mail herr-nilsson-$name" >&2; exit 2 ;;
  esac
  seen
  echo "decide #$pr: asked herr-nilsson-$name as ${id##*$'\n'} ($ask); wait for the yes, nothing was queued"
  exit 3
fi

# A message of its own: GitHub's default quotes the branch's commits, and a `[skip ci]` in one skips CI on the base branch.
message=$("$forge" pr squash-message "$pr" 2>"$errors") && [ -n "$message" ] ||
  { cat "$errors" >&2; echo "cannot read #$pr's commits" >&2; exit 2; }
"$forge" pr merge "$pr" --squash --auto --subject "${message%%$'\n'*}" --body-file - --match-head-commit "$head" <<<"${message#*$'\n\n'}" >/dev/null || { echo "forge pr merge $pr --squash --auto failed" >&2; exit 2; }
# A green PR can merge before the train's next poll: this marker makes the train track it, and so report the merge.
{ mkdir -p "$state" && : >"$state/queued-$pr"; } || echo "cannot tell the merge train about #$pr: its merge may go unreported" >&2
rm -f "$state/waiting-$pr"
gated queued
if [ "$auto" = false ]; then
  echo "queued #$pr: merged at once, as auto-merge is off in this repo; the merge train reports it"
else
  echo "queued #$pr: auto-merge on; the merge train lands it"
fi
