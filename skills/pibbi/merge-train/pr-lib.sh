# What the ready gate and order.sh read about a PR, the same way, and the issues a PR works on, which the merge train and
# the dispatcher match to a session. Sourced, not run; $repo is owner/name (work_issues asks the checkout's repo).

# listable PR COUNT: exit 2 for a PR with more files than GitHub lists, 3000; it cuts the list there without an error.
listable() {
  [ "$2" -le 3000 ] || { echo "#$1 changes more files than GitHub lists (3000)" >&2; exit 2; }
}

# files_of PR COUNT: the PR's paths, a renamed file's old one too. Not `gh pr diff`, which fails on a very large diff.
files_of() {
  listable "$1" "$2"
  gh api --paginate "repos/$repo/pulls/$1/files?per_page=100" --jq '.[] | .filename, .previous_filename // empty' ||
    { echo "cannot list #$1's files" >&2; exit 2; }
}

# open_threads PR: the number of unresolved review threads
open_threads() {
  gh api graphql -F owner="${repo%/*}" -F name="${repo#*/}" -F number="$1" -f query='
    query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100) { nodes { isResolved } } } }
    }' --jq '[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)] | length' ||
    { echo "cannot read #$1's review threads" >&2; exit 2; }
}

# needs_human VIEW: what of the PR whose `gh pr view --json labels,closingIssuesReferences,headRefName` is VIEW has
# needs-human: the PR, an issue it closes (read in its own repo) or its spec issue (branch spec/<n>-…). Empty when none.
needs_human() {
  local issues issue other labels flagged
  # One issue a word: #n in the PR's repo, owner/repo#n elsewhere.
  issues=$(jq -r --arg repo "$repo" '[.closingIssuesReferences[] | {n: .number, repo: "\(.repository.owner.login)/\(.repository.name)"}] as $closed
    | ($closed[] | "\(if .repo == $repo then "" else .repo end)#\(.n)"),
      (.headRefName | capture("^spec/(?<n>[0-9]+)-").n | select(tonumber | IN($closed[].n) | not) | "#\(.)")' <<<"$1" | sort -u)
  flagged=$(jq -r 'if any(.labels[]; .name == "needs-human") then "the PR" else empty end' <<<"$1")
  for issue in $issues; do
    other=${issue%#*}
    labels=$(gh issue view "${issue#*#}" ${other:+-R "$other"} --json labels -q '.labels[].name') || { echo "cannot read issue $issue" >&2; exit 2; }
    grep -qx needs-human <<<"$labels" && flagged="${flagged:+$flagged, }issue $issue"
  done
  echo "$flagged"
}

# held_by HOLD FILES: exit 0 when the hold's text (after `- hold:`) covers one of FILES, one path a line
held_by() {
  local words word f globs=()
  read -ra words <<<"${1//\`/}"
  for word in "${words[@]}"; do
    word=${word%[,:;]}
    [[ $word == */* || $word == *'*'* || $word =~ [^.]\.[^.] ]] || break
    word=${word#./} word=${word#/} word=${word%/}
    # Braces, a list with no space, escapes and quotes would match nothing: hold rather than let a PR through.
    [[ -n $word && $word != *[{},\;\\\"\']* ]] || return 0
    word=${word//\[/\\[} word=${word//\(/\\(} # `[slug]` and `(auth)` are directory names here, not patterns
    globs+=("${word//'**/'/*}")           # `**/` is any number of directories, none included
  done
  [ ${#globs[@]} -gt 0 ] || return 0
  while read -r f; do
    for word in "${globs[@]}"; do
      # shellcheck disable=SC2053 # globs, on purpose
      [[ $f == $word || $f == $word/* ]] && return 0
    done
  done <<<"$2"
  return 1
}

# work_issues PR BRANCH [PR BRANCH]...: a line `PR ISSUE...` for each PR: the number in its branch (`<n>-`) and that
# issue's parent, then the issues it closes, each with its parent. Only this repo's issues: another's number is not ours.
# One query. A number that is no issue answers null,
# and gh exits 1 with the rest of the data, which counts. With no data: returns 1, gh's words on stderr.
work_issues() {
  local prs query out
  prs=$(jq -cn '$ARGS.positional as $a | [range(0; $a | length; 2) as $i
    | {pr: ($a[$i] | tonumber), n: ([$a[$i + 1] | capture("(^|/)(?<n>[0-9]{1,9})-").n | tonumber][0])}]' --args "$@")
  query=$(jq -r '"query($owner:String!,$name:String!){repository(owner:$owner,name:$name){nameWithOwner "
    + ([(.[] | "p\(.pr):pullRequest(number:\(.pr)){closingIssuesReferences(first:20){nodes{number repository{nameWithOwner} parent{number repository{nameWithOwner}}}}}"),
        ([.[].n | values] | unique[] | "i\(.):issue(number:\(.)){number parent{number repository{nameWithOwner}}}")] | join(" ")) + "}}"' <<<"$prs")
  out=$(gh api graphql -F owner='{owner}' -F name='{repo}' -f query="$query")
  # -e: an empty answer fails too
  jq -er --argjson prs "$prs" '.data.repository // error("no data") | . as $r
    | def here: values | select((.repository.nameWithOwner | ascii_downcase) == ($r.nameWithOwner | ascii_downcase)) | .number;
    $prs[] | . as $p
    | [ ($p.n | values | $r["i\(.)"] | values | .number, (.parent | here)),
        ($r["p\($p.pr)"].closingIssuesReferences.nodes[]? | here, (.parent | here)) ]
    | reduce .[] as $i ([]; if index($i) then . else . + [$i] end)
    | "\($p.pr) \(join(" "))"' <<<"$out" 2>/dev/null || return 1
}
