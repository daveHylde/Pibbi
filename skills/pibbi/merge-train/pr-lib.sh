# What the ready gate and the train read about a PR. They call forge, which reads GitHub over REST where it can: every session of a
# user shares GraphQL's quota. Sourced, not run; $repo is owner/name.

# By path: these run outside a session too. forge is gh in a GitHub repo.
forge="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../scripts/bin" && pwd)/forge"

# listable PR COUNT: exit 2 for a PR with more files than GitHub lists, 3000; it cuts the list there without an error.
listable() {
  [ "$2" -le 3000 ] || { echo "#$1 changes more files than GitHub lists (3000)" >&2; exit 2; }
}

# hold_labels VIEW: the PR's labels that stop it merging until removed, needs-human apart: on-hold, merge-later.
# Exit 2 when the labels cannot be read (null or malformed): unreadable labels must stop, not pass.
hold_labels() {
  jq -r '[.labels[].name | ascii_downcase | select(. == "on-hold" or . == "merge-later")] | join(", ")' <<<"$1" || return 2
}

# open_threads PR: the number of unresolved review threads
open_threads() {
  "$forge" pr threads "$1" -R "$repo" --jq length || { echo "cannot read #$1's review threads" >&2; exit 2; }
}

# needs_human PR VIEW: what of the PR whose `forge pr view --json labels,headRefName` is VIEW has needs-human:
# the PR, an issue it closes (read in its own repo) or its spec issue (branch spec/<n>-…). Empty when none. $errors is a
# scratch file.
needs_human() {
  local issues issue other labels flagged closed
  # Only GraphQL knows the linked issues, so they are read here, once all else holds.
  closed=$("$forge" pr view "$1" --json closingIssuesReferences 2>"$errors") || { cat "$errors" >&2; echo "cannot read the issues #$1 closes" >&2; exit 2; }
  # One issue a word: #n in the PR's repo, owner/repo#n elsewhere.
  issues=$(jq -r --arg repo "$repo" --argjson closed "$closed" '. + $closed | [.closingIssuesReferences[] | {n: .number, repo: "\(.repository.owner.login)/\(.repository.name)"}] as $closed
    | ($closed[] | "\(if .repo == $repo then "" else .repo end)#\(.n)"),
      (.headRefName | capture("^spec/(?<n>[0-9]+)-").n | select(tonumber | IN($closed[].n) | not) | "#\(.)")' <<<"$2" | sort -u) || { echo "cannot read the issues #$1 closes" >&2; exit 2; }
  flagged=$(jq -r 'if any(.labels[]; (.name | ascii_downcase) == "needs-human") then "the PR" else empty end' <<<"$2") || { echo "cannot read #$1's labels" >&2; exit 2; }
  for issue in $issues; do
    other=${issue%#*}
    labels=$("$forge" issue view "${issue#*#}" ${other:+-R "$other"} --json labels -q '.labels[].name') || { echo "cannot read issue $issue" >&2; exit 2; }
    grep -iqx needs-human <<<"$labels" && flagged="${flagged:+$flagged, }issue $issue"
  done
  echo "$flagged"
}

# change_of: a hash of the diff of PR $pr, whose `forge pr view --json changedFiles` is $view, without its line numbers:
# new work changes it; merging the base branch does so only when it changes the lines around the PR's own.
change_of() {
  listable "$pr" "$(jq -r '.changedFiles // 0' <<<"$view")"
  "$forge" api --paginate "repos/$repo/pulls/$pr/files?per_page=100" --jq '.[] | [.filename, .previous_filename, .status,
    (if .patch then [.patch | split("\n")[] | select(startswith("@@") | not)] else .sha end)] | tojson' | sha256sum | cut -c1-12
}

# keep_approval: an approval outlives one run, a red check and a pull from the train. $approved is --approved's id, or
# empty; it is kept in $state/approved-$pr. PR $pr no longer being the approved change puts needs-human back and sets
# $flagged, before anything can merge or queue it.
keep_approval() {
  local approval=$state/approved-$pr change
  [ -n "$approved" ] || [ -e "$approval" ] || return 0
  change=$(change_of) || { echo "cannot read #$pr's change" >&2; exit 2; }
  if [ "$change" = "${approved:-$(cat "$approval")}" ]; then
    { mkdir -p "$state" && echo "$change" >"$approval"; } || { echo "cannot record #$pr's approval" >&2; exit 2; }
  else
    "$forge" pr edit "$pr" --add-label needs-human >/dev/null || { echo "cannot label #$pr needs-human" >&2; exit 2; }
    flagged="the PR (it is not the change the user approved)"
  fi
}
