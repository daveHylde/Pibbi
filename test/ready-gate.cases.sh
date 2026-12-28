# Cases for test/ready-gate.test.ts: the ready gate and bare shippediduda's merge check decide what happens to a PR.
# Each test_ function runs in its own bash with $T a fresh temp dir and $GATE the ready-gate script.
export GH_REST="${CASES%/*}/gh-rest.sh"

fail() { echo "FAIL: $*" >&2; exit 1; }

# A fake gh answering from fixtures in $T/gh (view-N.json, settings.json, runs.json, threads.json, files-N.txt, issue-N.json,
# issue-OWNER_REPO-N.json for -R OWNER/REPO),
# applying -q/--jq as gh does, and logging every call to $T/gh.log. a fake sleep logs to $T/sleep.log and returns at once.
# view-N.later.json replaces view-N.json after the first view that asks for `mergeable`, as GitHub computes it late.
setup_gate() {
  mkdir -p "$T/bin" "$T/gh"
  echo '{"nameWithOwner":"o/r"}' >"$T/gh/repo.json"
  cat >"$T/bin/gh" <<'EOF'
#!/bin/bash
. "$GH_REST"
echo "$*" >>"$T/gh.log"
q=. f=""
args=("$@")
other=""
for i in "${!args[@]}"; do case ${args[$i]} in -q | --jq) q=${args[$((i + 1))]} ;; -R) other=${args[$((i + 1))]} ;; esac; done
case "$1 $2" in
  "repo view") f=repo.json ;;
  "pr list") f=prs.json ;;
  "pr view")
    [ -f "$T/gh/hint" ] && cat "$T/gh/hint" >&2
    [ -f "$T/gh/fail-view" ] && { echo "GraphQL: Could not resolve to a PullRequest" >&2; exit 1; }
    f="view-$3.json"
    if [[ $* == *mergeable* ]] && [ -f "$T/gh/view-$3.later.json" ]; then
      jq -r "$q" "$T/gh/$f"
      exec mv "$T/gh/view-$3.later.json" "$T/gh/$f"
    fi ;;
  "api repos/o/r") [ -f "$T/gh/fail-settings" ] && { echo "HTTP 502" >&2; exit 1; }; f=settings.json ;;
  "run list") [ -f "$T/gh/fail-runs" ] && exit 1; f=runs.json ;;
  "pr checks") [ -f "$T/gh/fail-checks" ] && exit 1; f="checks-$3.json" ;;
  "api graphql") [ -f "$T/gh/fail-threads" ] && exit 1; f=threads.json ;;
  "issue view") [ -f "$T/gh/fail-issue" ] && exit 1; f="issue-${other:+${other//\//_}-}$3.json" ;;
  "api --paginate")
    [ -f "$T/gh/fail-files" ] && exit 1
    n=${3#*/pulls/}
    jq -R --arg sha "$(cat "$T/gh/sha" 2>/dev/null)" --rawfile p <(cat "$T/gh/patch" 2>/dev/null) 'split(" ") | {filename: .[0], status: "modified", sha: $sha} + if $p != "" then {patch: $p} else {} end + if .[1] then {previous_filename: .[1]} else {} end' "$T/gh/files-${n%%/*}.txt" | jq -s . | jq -r "$q"
    exit ;;
  "pr merge") [ -f "$T/gh/fail-merge" ] && exit 1; exit 0 ;;
  "pr edit") [ -f "$T/gh/fail-edit" ] && exit 1; exit 0 ;;
  *) exit 0 ;;
esac
[ -f "$T/gh/$f" ] && jq -rc "$q" "$T/gh/$f"
EOF
  printf '#!/bin/bash\necho "$*" >>"$T/sleep.log"\n' >"$T/bin/sleep"
  chmod +x "$T/bin/gh" "$T/bin/sleep"
  auto_merge true
  ready_pr 12
}

# ready_pr N [branch] [label…]: PR N, mergeable into main, CI green on its head, no unresolved thread, touching docs/a.md
ready_pr() {
  local n=$1 branch=${2:-spec/7-thing}
  shift $(($# < 2 ? $# : 2))
  jq -n --argjson n "$n" --arg b "$branch" --args '{number: $n, title: "Thing", url: "https://github.com/o/r/pull/\($n)",
    headRefOid: "sha\($n)", headRefName: $b, baseRefName: "main", state: "OPEN", isDraft: false, mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN", labels: [$ARGS.positional[] | {name: .}], closingIssuesReferences: []}' \
    "$@" >"$T/gh/view-$n.json"
  echo '[{"databaseId":1,"workflowName":"CI","status":"completed","conclusion":"success","createdAt":"2026-12-20T10:00:00Z"}]' >"$T/gh/runs.json"
  threads true true
  echo docs/a.md >"$T/gh/files-$n.txt"
  echo '[{"bucket":"pass"}]' >"$T/gh/checks-$n.json"
  echo '{"labels":[]}' >"$T/gh/issue-7.json"
}

# threads RESOLVED…: the PR's review threads, true or false each
threads() {
  printf '%s\n' "$@" | jq -n '{data: {repository: {pullRequest: {reviewThreads: {nodes: [inputs | {isResolved: ., comments: {nodes: []}}]}}}}}' >"$T/gh/threads.json"
}

# closes N [owner/repo]: PR 12 closes issue N, in the shape `gh pr view --json closingIssuesReferences` returns
closes() {
  local repo=${2:-o/r}
  jq --argjson n "$1" --arg o "${repo%/*}" --arg r "${repo#*/}" \
    '.closingIssuesReferences += [{number: $n, repository: {name: $r, owner: {login: $o}}}]' "$T/gh/view-12.json" >"$T/v" &&
    mv "$T/v" "$T/gh/view-12.json"
}

run_gate() {
  OUT=$(cd "$T" && PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" bash "$GATE" "$@" 2>&1)
  CODE=$?
}

queued() { grep -q '^pr merge 12 --squash --auto --subject ' "$T/gh.log"; }

test_queues_a_green_pr_under_all() {
  setup_gate
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  queued || fail "did not queue #12: $(cat "$T/gh.log")"
  [[ $OUT == "queued #12"* ]] || fail "stdout: $OUT"
}

# spec3183-owner, 2026-12-21: 'Pi PR review' runs on workflow_run against main's SHA; the head only has its skipped
# review_requested run, which held the PR not-ready until a workflow_dispatch.
test_queues_a_green_pr_whose_review_run_on_the_head_was_skipped() {
  setup_gate
  echo '[{"databaseId":1,"workflowName":"CI","status":"completed","conclusion":"success","createdAt":"2026-12-20T10:00:00Z"},
    {"databaseId":2,"workflowName":"Pi PR review","status":"completed","conclusion":"skipped","createdAt":"2026-12-20T11:00:00Z"}]' >"$T/gh/runs.json"
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  queued || fail "did not queue #12: $(cat "$T/gh.log")"
}

test_routes_needs_human_on_the_spec_to_verify_first() {
  setup_gate
  echo '{"labels":[{"name":"needs-human"}]}' >"$T/gh/issue-7.json"
  run_gate 12
  [ "$CODE" = 4 ] || fail "exit $CODE, not verify (4): $OUT"
  queued && fail "queued a needs-human PR"
  [[ $OUT == "verify #12"* ]] || fail "stdout: $OUT"
}

test_routes_needs_human_on_the_pr_or_a_closed_issue_to_verify() {
  setup_gate
  ready_pr 12 fix-typo needs-human
  run_gate 12
  [ "$CODE" = 4 ] || fail "PR label: exit $CODE, not verify (4): $OUT"
  ready_pr 12 fix-typo Needs-Human
  run_gate 12
  [ "$CODE" = 4 ] || fail "mixed-case PR label: exit $CODE, not verify (4): $OUT"
  ready_pr 12 fix-typo
  closes 9
  echo '{"labels":[{"name":"needs-human"}]}' >"$T/gh/issue-9.json"
  run_gate 12
  [ "$CODE" = 4 ] || fail "closed issue's label: exit $CODE, not verify (4): $OUT"
  queued && fail "queued a needs-human PR"
  true
}

# #383: the branch's spec issue is in another repo; the gate looked it up in the PR's and exited 2.
test_reads_a_closed_issue_in_the_repo_it_is_in() {
  setup_gate
  closes 7 o/spec
  echo '{"labels":[{"name":"needs-human"}]}' >"$T/gh/issue-o_spec-7.json"
  run_gate 12
  [ "$CODE" = 4 ] || fail "needs-human: exit $CODE, not verify (4): $OUT"
  [[ $OUT == "verify #12: needs-human on issue o/spec#7;"* ]] || fail "stdout: $OUT"
  queued && fail "queued a needs-human PR"
  echo '{"labels":[]}' >"$T/gh/issue-o_spec-7.json"
  run_gate 12
  [ "$CODE" = 0 ] || fail "no needs-human: exit $CODE, not queued (0): $OUT"
  queued || fail "did not queue #12"
}

test_ignores_the_prs_repos_issue_with_the_number_of_a_closed_one_elsewhere() {
  setup_gate
  closes 7 o/spec
  echo '{"labels":[]}' >"$T/gh/issue-o_spec-7.json"
  echo '{"labels":[{"name":"needs-human"}]}' >"$T/gh/issue-7.json"
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  queued || fail "did not queue #12"
}

test_looks_the_branch_number_up_when_no_closing_reference_carries_it() {
  setup_gate
  closes 9 o/spec
  echo '{"labels":[]}' >"$T/gh/issue-o_spec-9.json"
  echo '{"labels":[{"name":"needs-human"}]}' >"$T/gh/issue-7.json"
  run_gate 12
  [ "$CODE" = 4 ] || fail "exit $CODE, not verify (4): $OUT"
  [[ $OUT == "verify #12: needs-human on issue #7;"* ]] || fail "stdout: $OUT"
}

test_an_issue_that_cannot_be_read_exits_2_naming_it() {
  setup_gate
  closes 7 o/spec
  run_gate 12
  [ "$CODE" = 2 ] || fail "other repo: exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot read issue o/spec#7"* ]] || fail "not named: $OUT"
  ready_pr 12
  rm "$T/gh/issue-7.json"
  run_gate 12
  [ "$CODE" = 2 ] || fail "own repo: exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot read issue #7"* ]] || fail "not named: $OUT"
  queued && fail "queued #12"
  true
}

test_lists_what_is_missing() {
  setup_gate
  echo '[{"databaseId":5,"workflowName":"CI","status":"completed","conclusion":"failure","createdAt":"2026-12-20T10:00:00Z"},
    {"databaseId":6,"workflowName":"Lint","status":"in_progress","conclusion":null,"createdAt":"2026-12-20T10:00:00Z"}]' >"$T/gh/runs.json"
  threads true false false
  run_gate 12
  [ "$CODE" = 1 ] || fail "exit $CODE, not not-ready (1): $OUT"
  queued && fail "queued a red PR"
  [[ $OUT == "not-ready #12"* ]] || fail "stdout: $OUT"
  [[ $OUT == *"CI 5 completed/failure"* ]] || fail "failing check not named: $OUT"
  [[ $OUT == *"Lint 6 in_progress/-"* ]] || fail "pending check not named: $OUT"
  [[ $OUT == *"2 unresolved review threads"* ]] || fail "thread count not named: $OUT"
}

test_a_draft_is_not_ready() {
  setup_gate
  jq '.isDraft = true' "$T/gh/view-12.json" >"$T/v" && mv "$T/v" "$T/gh/view-12.json"
  run_gate 12
  [ "$CODE" = 1 ] || fail "exit $CODE, not not-ready (1): $OUT"
  [[ $OUT == *"it is a draft"* ]] || fail "draft not named: $OUT"
  queued && fail "queued a draft"
  true
}

test_needs_human_and_red_ci_queue_nothing() {
  setup_gate
  ready_pr 12 spec/7-thing needs-human
  run_gate 12
  [ "$CODE" = 4 ] || fail "needs-human: exit $CODE, not verify (4): $OUT"
  ready_pr 12
  threads false
  run_gate 12
  [ "$CODE" = 1 ] || fail "open thread: exit $CODE, not not-ready (1): $OUT"
  queued && fail "queued past needs-human or a red PR"
  true
}

test_a_failed_queue_or_bad_arguments_exit_2() {
  setup_gate
  touch "$T/gh/fail-merge"
  run_gate 12
  [ "$CODE" = 2 ] || fail "failed merge: exit $CODE, not 2: $OUT"
  run_gate
  [ "$CODE" = 2 ] || fail "no PR: exit $CODE, not 2: $OUT"
  run_gate 12 --bogus
  [ "$CODE" = 2 ] || fail "unknown flag: exit $CODE, not 2: $OUT"
  true
}

test_gh_failing_in_ci_green_exits_2_not_not_ready() {
  setup_gate
  touch "$T/gh/fail-runs"
  run_gate 12
  [ "$CODE" = 2 ] || fail "ci-green.sh could not list runs: exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot list runs"* ]] || fail "stdout/stderr does not say why: $OUT"
  [[ $OUT == *not-ready* ]] && fail "reported not-ready: $OUT"
  queued && fail "queued #12"
  true
}

# Jobbi PRs 3311 and 3313, 2026-12-22: already green, they merged seconds after the gate queued them, before the
# train's next poll, and their owners never got merged #N.
test_a_pr_merged_before_the_trains_first_poll_is_reported_once() {
  setup_gate
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  echo '[]' >"$T/gh/prs.json"
  jq '.state = "MERGED"' "$T/gh/view-12.json" >"$T/gh/v" && mv "$T/gh/v" "$T/gh/view-12.json"
  for _ in 1 2; do
    PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" bash "$(dirname "$GATE")/merge-train.sh" --once >>"$T/train.log" 2>&1
  done
  [ "$(grep -c 'merged #12' "$T/train.log")" = 1 ] || fail "merge not reported once: $(cat "$T/train.log")"
}

test_a_marker_that_cannot_be_written_warns_but_the_pr_stays_queued() {
  setup_gate
  mkdir -p "$T/state" && touch "$T/state/merge-train"
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  [[ $OUT == *"its merge may go unreported"*"queued #12"* ]] || fail "no warning: $OUT"
}

test_a_pr_that_is_not_queued_leaves_no_marker() {
  setup_gate
  threads false
  run_gate 12
  [ -e "$T/state/merge-train/o_r/queued-12" ] && fail "marker left for a PR that was not queued"
  true
}

test_ghs_usage_hint_stays_out_of_the_not_ready_message_and_real_errors_stay_in() {
  setup_gate
  cat >"$T/gh/hint" <<'EOF'
hint: if you need to wait for this pull request to be reviewed, merged, or closed before continuing, use this instead of polling:
    gh event listen --resource https://github.com/o/r/pull/12 --event com.github.pull_request.review.submitted.v1,com.github.pull_request.state.changed.v1
  - It prints the first event as a JSON line on stdout and exits; run it again to wait for the next one.
  - Add `--timeout` to stop waiting after a while, for example `--timeout 30m`; it then exits with status 8.
  - Events carry no details; read the pull request to see what changed.
  - It misses changes made before it starts, so read the pull request once it is running.
  - See `gh event listen --help` for other event types.
EOF
  echo '[{"databaseId":1,"workflowName":"CI","status":"in_progress","conclusion":null,"createdAt":"2026-12-20T10:00:00Z"}]' >"$T/gh/runs.json"
  run_gate 12
  [ "$CODE" = 1 ] || fail "exit $CODE: $OUT"
  grep -q '^not-ready #12: CI: ' <<<"$OUT" || fail "no CI line: $OUT"
  grep -q 'gh event\|hint:' <<<"$OUT" && fail "the hint reached the message: $OUT"
  : >"$T/gh/fail-view"
  err=$(PATH="$T/bin:$PATH" bash "${GATE%/*}/ci-green.sh" 12 2>&1)
  grep -q 'Could not resolve to a PullRequest' <<<"$err" || fail "lost gh's error: $err"
}

test_shows_gh_error_when_the_pr_cannot_be_read() {
  setup_gate
  touch "$T/gh/fail-view"
  run_gate 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"Could not resolve to a PullRequest"*"cannot read #12"* ]] || fail "output: $OUT"
  queued && fail "queued #12"
  true
}

# verify_round: PR 12's verify round, its change in $ID, up to the user's approval: needs-human goes on, then off
verify_round() {
  jq '.labels = [{name: "needs-human"}]' "$T/gh/view-12.json" >"$T/v" && cp "$T/v" "$T/gh/view-12.json"
  run_gate 12
  [ "$CODE" = 4 ] && [[ $OUT =~ on\ change\ ([0-9a-f]{12}), ]] || fail "no verify round ($CODE): $OUT"
  ID=${BASH_REMATCH[1]}
  unlabel
}
unlabel() { jq '.labels = []' "$T/gh/view-12.json" >"$T/v" && cp "$T/v" "$T/gh/view-12.json"; }
patch() { printf '%s\n' "$@" >"$T/gh/patch"; }
relabelled() { grep -qx 'pr edit 12 --add-label needs-human' "$T/gh.log"; }

test_new_work_after_an_approval_needs_a_new_verify_round() {
  setup_gate
  for new in ' same|-old|+new|+more' '-old|+new| same'; do
    patch '@@ -1,2 +1,2 @@' ' same' '-old' '+new'
    verify_round
    run_gate --approved "$ID" 12
    [ "$CODE" = 0 ] || fail "not queued ($CODE): $OUT"
    IFS='|' read -ra lines <<<"$new"
    patch '@@ -1,2 +1,2 @@' "${lines[@]}"
    : >"$T/gh.log"
    threads false
    run_gate 12
    [ "$CODE" = 1 ] && relabelled || fail "a red PR kept an old approval ($CODE): $OUT"
    threads true
    jq '.labels = [{name: "needs-human"}]' "$T/gh/view-12.json" >"$T/v" && cp "$T/v" "$T/gh/view-12.json"
    run_gate 12
    [ "$CODE" = 4 ] || fail "new work was not verified ($CODE): $OUT"
    queued && fail "queued unverified work"
    unlabel
  done
}

test_new_work_after_a_pull_from_the_train_needs_a_new_verify_round() {
  setup_gate
  patch '@@ -1 +1 @@' '+a'
  verify_round
  run_gate --approved "$ID" 12
  [ "$CODE" = 0 ] || fail "not queued ($CODE): $OUT"
  run_gate 12
  [ "$CODE" = 0 ] || fail "asked again for an approved change ($CODE): $OUT"
  patch '@@ -1 +1 @@' '+b'
  run_gate 12
  [ "$CODE" = 4 ] && relabelled || fail "queued a fix the user never saw ($CODE): $OUT"
}

test_an_approval_survives_a_red_check_and_merging_the_base() {
  setup_gate
  patch '@@ -1,2 +1,2 @@' ' same' '-old' '+new'
  verify_round
  threads false
  run_gate --approved "$ID" 12
  [ "$CODE" = 1 ] || fail "exit $CODE, not 1: $OUT"
  threads true
  patch '@@ -9,2 +9,2 @@ moved' ' same' '-old' '+new'
  run_gate 12
  [ "$CODE" = 0 ] || fail "the approval was lost ($CODE): $OUT"
}

test_an_approval_it_cannot_check_or_record_exits_2() {
  setup_gate
  verify_round
  : >"$T/gh/fail-files"
  run_gate --approved "$ID" 12
  [ "$CODE" = 2 ] || fail "approved a change it could not read ($CODE): $OUT"
  rm "$T/gh/fail-files"
  mkdir -p "$T/state/merge-train/o_r/approved-12"
  run_gate --approved "$ID" 12
  [ "$CODE" = 2 ] && [[ $OUT == *"cannot record #12's approval"* ]] || fail "exit $CODE: $OUT"
  for id in "" 12 xyz; do
    run_gate --approved "$id" 12
    [ "$CODE" = 2 ] || fail "took '$id' for a change ($CODE): $OUT"
  done
  queued && fail "queued it anyway"
  true
}

test_a_replaced_binary_file_voids_an_approval_even_when_the_label_fails() {
  setup_gate
  echo b1 >"$T/gh/sha"
  verify_round
  run_gate --approved "$ID" 12
  [ "$CODE" = 0 ] || fail "not queued ($CODE): $OUT"
  echo b2 >"$T/gh/sha"
  : >"$T/gh.log"
  run_gate 12
  [ "$CODE" = 4 ] && relabelled || fail "a new binary kept the approval ($CODE): $OUT"
  : >"$T/gh/fail-edit"
  run_gate 12
  [ "$CODE" = 2 ] && [[ $OUT == *"cannot label #12 needs-human"* ]] || fail "exit $CODE: $OUT"
  queued && fail "queued it anyway"
  true
}

test_a_verify_round_needs_a_change_it_can_read() {
  setup_gate
  ready_pr 12 spec/7-thing needs-human
  : >"$T/gh/fail-files"
  run_gate 12
  [ "$CODE" = 2 ] && [[ $OUT == *"cannot read #12's change"* ]] || fail "exit $CODE: $OUT"
}

# auto_merge true|false|null: the repo's allow_auto_merge
auto_merge() { echo "{\"allow_auto_merge\":$1}" >"$T/gh/settings.json"; }
# pr_is FILTER: PR 12's view, changed by a jq filter
pr_is() { jq "$1" "$T/gh/view-12.json" >"$T/v" && mv "$T/v" "$T/gh/view-12.json"; }
merge_ran() { grep -q '^pr merge ' "$T/gh.log"; }
# not_ready REASON: the gate said exactly that and queued nothing
not_ready() {
  [ "$CODE" = 1 ] || fail "exit $CODE, not not-ready (1): $OUT"
  [ "$OUT" = "not-ready #12: $1" ] || fail "said: $OUT"
  merge_ran && fail "ran gh pr merge: $(cat "$T/gh.log")"
  true
}
CONFLICT="it conflicts with main: merge main in, resolve, wait for green CI"

test_a_conflicting_pr_is_not_ready() {
  setup_gate
  for auto in true false; do
    auto_merge $auto
    for state in '.mergeable = "CONFLICTING" | .mergeStateStatus = "UNKNOWN"' '.mergeStateStatus = "DIRTY"'; do
      ready_pr 12
      pr_is "$state"
      run_gate 12
      not_ready "$CONFLICT"
    done
  done
}

test_a_conflict_joins_the_other_reasons_and_an_approval_does_not_pass_it() {
  setup_gate
  verify_round
  pr_is '.mergeable = "CONFLICTING" | .baseRefName = "spec/7-thing"'
  threads false
  run_gate 12
  not_ready "1 unresolved review threads; it conflicts with spec/7-thing: merge spec/7-thing in, resolve, wait for green CI"
  threads true
  run_gate --approved "$ID" 12
  not_ready "it conflicts with spec/7-thing: merge spec/7-thing in, resolve, wait for green CI"
  pr_is '.mergeable = "MERGEABLE"'
  run_gate 12
  [ "$CODE" = 0 ] || fail "the approval was lost ($CODE): $OUT"
}

test_a_draft_is_not_ready_and_stays_a_draft() {
  setup_gate
  for auto in true false; do
    auto_merge $auto
    pr_is '.isDraft = true | .mergeStateStatus = "DRAFT"'
    run_gate 12
    not_ready "it is a draft: once the user asked to ship it, run forge pr ready 12"
  done
  grep -q '^pr ready' "$T/gh.log" && fail "marked it ready itself"
  true
}

test_with_auto_merge_off_a_pr_that_cannot_merge_now_is_not_ready() {
  setup_gate
  auto_merge false
  pr_is '.mergeStateStatus = "BEHIND"'
  run_gate 12
  not_ready "it is behind main and auto-merge is off in this repo, so the merge train cannot bring it level: merge main in, wait for green CI"
  pr_is '.mergeStateStatus = "BLOCKED"'
  run_gate 12
  not_ready "a branch rule blocks it (e.g. a missing review), and with auto-merge off it cannot wait in the train"
  pr_is '.mergeStateStatus = "UNKNOWN" | .mergeable = "UNKNOWN"'
  run_gate 12
  not_ready "the forge has not said it can merge (UNKNOWN) and auto-merge is off in this repo: run the gate again"
}

test_a_block_that_open_threads_explain_names_no_branch_rule() {
  setup_gate
  auto_merge false
  pr_is '.mergeStateStatus = "BLOCKED"'
  threads false
  run_gate 12
  not_ready "1 unresolved review threads"
  [[ $OUT != *"branch rule"* ]] || fail "blamed a branch rule: $OUT"
}

test_with_auto_merge_on_a_behind_or_blocked_pr_queues_for_the_train() {
  setup_gate
  for state in BEHIND BLOCKED UNKNOWN; do
    pr_is ".mergeStateStatus = \"$state\""
    run_gate 12
    [ "$CODE" = 0 ] || fail "$state: exit $CODE, not queued (0): $OUT"
    [ "$OUT" = "queued #12: auto-merge on; the merge train lands it" ] || fail "$state: said: $OUT"
  done
}

test_with_auto_merge_off_a_mergeable_pr_is_queued_and_said_to_merge_at_once() {
  setup_gate
  auto_merge false
  for state in CLEAN HAS_HOOKS UNSTABLE; do
    pr_is ".mergeStateStatus = \"$state\""
    : >"$T/gh.log"
    rm -rf "$T/state/merge-train"
    run_gate 12
    [ "$CODE" = 0 ] || fail "$state: exit $CODE, not queued (0): $OUT"
    queued || fail "$state: did not run gh pr merge"
    [ "$OUT" = "queued #12: merged at once, as auto-merge is off in this repo; the merge train reports it" ] || fail "$state: said: $OUT"
    [ -e "$T/state/merge-train/o_r/queued-12" ] || fail "$state: no marker for the train"
  done
}

test_reads_an_unknown_mergeability_again() {
  setup_gate
  jq '.mergeable = "CONFLICTING" | .mergeStateStatus = "DIRTY"' "$T/gh/view-12.json" >"$T/gh/view-12.later.json"
  pr_is '.mergeable = "UNKNOWN" | .mergeStateStatus = "UNKNOWN"'
  run_gate 12
  not_ready "$CONFLICT"
  [ "$(cat "$T/sleep.log")" = 2 ] || fail "slept: $(cat "$T/sleep.log")"
}

test_gives_up_on_an_unknown_mergeability_after_three_more_reads() {
  setup_gate
  pr_is '.mergeable = "UNKNOWN" | .mergeStateStatus = "UNKNOWN"'
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  # Four of the gate, one of ci-green.sh for the head, one for the squash message's title.
  [ "$(grep -c '^pr view 12 .*mergeable' "$T/gh.log")" = 6 ] || fail "reads: $(cat "$T/gh.log")"
}

test_an_unreadable_auto_merge_setting_exits_2() {
  setup_gate
  touch "$T/gh/fail-settings"
  run_gate 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"HTTP 502"*"cannot read whether o/r has auto-merge on"* ]] || fail "output: $OUT"
  merge_ran && fail "ran gh pr merge"
  true
}

test_an_auto_merge_setting_the_token_cannot_see_counts_as_on() {
  setup_gate
  auto_merge null
  pr_is '.mergeStateStatus = "BEHIND"'
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  [ "$OUT" = "queued #12: auto-merge on; the merge train lands it" ] || fail "said: $OUT"
}

# PR #687, 2026-12-23: the default message quoted a commit's [skip ci], so CI on main was skipped after the merge.
test_the_squash_message_never_skips_ci() {
  setup_gate
  sed -i 's/^echo "\$\*" >>"\$T\/gh.log"$/&\n[ "$1 $2" != "pr merge" ] || cat >"$T\/body"/' "$T/bin/gh"
  jq '.title = "Fix it [ci skip]"' "$T/gh/view-12.json" >"$T/v" && mv "$T/v" "$T/gh/view-12.json"
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE: $OUT"
  grep -qF 'pr merge 12 --squash --auto --subject Fix it (#12) --body-file - ' "$T/gh.log" || fail "subject: $(cat "$T/gh.log")"
  [ "$(cat "$T/body")" = $'* feat: a thing\n\nWhy.' ] || fail "body: $(cat "$T/body")"
}

test_the_merge_matches_the_head_whose_ci_was_judged() {
  setup_gate
  jq '.headRefOid = "judged"' "$T/gh/view-12.json" >"$T/v" && mv "$T/v" "$T/gh/view-12.json"
  # A push lands once ci-green.sh has read the head's runs.
  sed -i '2a [ "$1 $2" != "run list" ] || { jq ".headRefOid = \\"pushed\\"" "$T/gh/view-12.json" >"$T/v" \&\& mv "$T/v" "$T/gh/view-12.json"; }' "$T/bin/gh"
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE: $OUT"
  grep -q '^pr merge 12 .* --match-head-commit judged$' "$T/gh.log" || fail "merge: $(cat "$T/gh.log")"
}

test_an_unreadable_squash_message_merges_nothing() {
  setup_gate
  sed -i '1a [[ $2 != */pulls/12/commits* ]] || { echo "HTTP 502" >\&2; exit 1; }' "$T/bin/gh"
  run_gate 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"HTTP 502"*"cannot read #12's commits"* ]] || fail "output: $OUT"
  merge_ran && fail "ran gh pr merge"
  true
}

# `forge` answering nothing: the scripts find it by their own path, so a copy of the skill gets one of its own.
test_an_empty_squash_message_merges_nothing() {
  setup_gate
  mkdir -p "$T/copy/skills" "$T/copy/scripts/bin"
  cp -r "${GATE%/*}/.." "$T/copy/skills/pibbi"
  printf '#!/bin/sh\n[ "$1 $2" != "pr squash-message" ] || exit 0\nexec "%s" "$@"\n' "${GATE%/skills/*}/scripts/bin/forge" >"$T/copy/scripts/bin/forge"
  chmod +x "$T/copy/scripts/bin/forge"
  GATE="$T/copy/skills/pibbi/merge-train/ready-gate.sh"
  run_gate 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot read #12's commits"* ]] || fail "output: $OUT"
  merge_ran && fail "ran gh pr merge"
  true
}

test_unreadable_linked_issues_exit_2() {
  setup_gate
  sed -i '2a [[ $* != *closingIssuesReferences* ]] || { echo "HTTP 502" >\&2; exit 1; }' "$T/bin/gh"
  run_gate 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"HTTP 502"*"cannot read the issues #12 closes"* ]] || fail "output: $OUT"
  merge_ran && fail "ran gh pr merge"
  true
}

# The manual queueing of merge-train's SKILL.md, step 1, as an agent runs it.
test_the_skills_queue_snippet_pins_the_head_and_skips_no_ci() {
  setup_gate
  local dir snippet
  dir=$(dirname "$GATE")
  snippet=$(sed -n '/^head=\$(<this dir>/,/^```$/p' "$dir/SKILL.md" | sed '$d; s/<N>/12/g')
  [ -n "$snippet" ] || fail "no snippet in SKILL.md"
  snippet=${snippet//<this dir>/$dir}
  queue() { PATH="$T/bin:$dir/../../../scripts/bin:$PATH" bash -c "$snippet" >/dev/null 2>&1; }
  queue || fail "failed: $(cat "$T/gh.log")"
  grep '^pr merge 12 --squash --auto' "$T/gh.log" | grep -q -- '--match-head-commit sha12' || fail "not pinned: $(cat "$T/gh.log")"
  grep '^pr merge' "$T/gh.log" | grep -qi 'skip ci' && fail "quotes [skip ci]"
  : >"$T/gh.log"; echo '[]' >"$T/gh/runs.json"
  queue && fail "went on with no CI run"
  grep -q '^pr merge' "$T/gh.log" && fail "merged a PR that is not green"
  true
}

test_the_gate_queues_nothing_when_the_repos_files_cannot_be_named() {
  setup_gate
  # A copy of the skill beside a forge that cannot say what the repo's files are named by.
  local real=$(cd "$(dirname "$GATE")/../../../scripts/bin" && pwd)/forge
  mkdir -p "$T/copy/skills/pibbi/merge-train" "$T/copy/scripts/bin"
  cp "$(dirname "$GATE")"/*.sh "$T/copy/skills/pibbi/merge-train/"
  printf '#!/bin/bash\n[ "$1 $2" != "repo key" ] || exit 1\nexec "%s" "$@"\n' "$real" >"$T/copy/scripts/bin/forge"
  chmod +x "$T/copy/scripts/bin/forge"
  GATE=$T/copy/skills/pibbi/merge-train/ready-gate.sh
  run_gate 12
  [ "$CODE" = 2 ] || fail "exit $CODE: $OUT"
  grep -q "cannot work out what o/r's files are named by" <<<"$OUT" || fail "$OUT"
  queued && fail "queued it"
  [ -e "$T/state/merge-train" ] && fail "wrote state: $(ls "$T/state/merge-train")"
  true
}

test_refuses_a_pr_labelled_on_hold_or_merge_later_and_says_why() {
  setup_gate
  for label in on-hold merge-later On-Hold; do
    ready_pr 12 fix-typo "$label"
    run_gate 12
    [ "$CODE" = 1 ] || fail "$label: exit $CODE, not not-ready (1): $OUT"
    [[ $OUT == "not-ready #12: it is labelled ${label,,}:"* ]] || fail "$label: stdout: $OUT"
  done
  queued && fail "queued a held PR"
  true
}

# Bare shippediduda: merge itself where no train runs, and leave a running train's PR to it.
run_check() {
  OUT=$(cd "$T" && PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" bash "${GATE%/*}/../shippediduda/merge-check.sh" "$@" 2>&1)
  CODE=$?
}

merged() { [ -f "$T/gh.log" ] && grep -q '^pr merge ' "$T/gh.log"; }

test_merge_check_says_merge_where_no_train_runs() {
  setup_gate
  ready_pr 12 fix-typo ui
  run_check 12
  [ "$CODE" = 0 ] && [ "$OUT" = "merge #12 sha12" ] || fail "exit $CODE: $OUT"
  # A train that stopped leaves its lock file behind.
  mkdir -p "$T/state/merge-train/o_r" && : >"$T/state/merge-train/o_r/lock"
  run_check 12
  [ "$CODE" = 0 ] && [ "$OUT" = "merge #12 sha12" ] || fail "stopped train: exit $CODE: $OUT"
  merged && fail "the check merged"
  true
}

test_merge_check_leaves_the_merge_to_a_running_train() {
  setup_gate
  ready_pr 12 fix-typo
  mkdir -p "$T/state/merge-train/o_r"
  exec 8>"$T/state/merge-train/o_r/lock"
  flock -n 8 || fail "cannot take the train's lock"
  run_check 12
  [ "$CODE" = 3 ] && [ "$OUT" = "train #12" ] || fail "exit $CODE: $OUT"
  merged && fail "the check merged a train's PR"
  true
}

# The probe is shared and let go at once: a second check, and a starting train, get the lock while the first reads CI.
test_two_merge_checks_at_once_do_not_see_each_other_as_a_train() {
  setup_gate
  ready_pr 12 fix-typo
  mkdir -p "$T/state/merge-train/o_r"
  # Another check in the middle of its probe.
  exec 8>"$T/state/merge-train/o_r/lock"
  flock -sn 8 || fail "cannot take a probe's lock"
  run_check 12
  [ "$CODE" = 0 ] && [ "$OUT" = "merge #12 sha12" ] || fail "during a probe: exit $CODE: $OUT"
  exec 8>&-
  # The first check stops in its CI read until the second is done.
  mv "$T/bin/gh" "$T/bin/gh.real"
  cat >"$T/bin/gh" <<'SH'
#!/bin/bash
if [[ "$*" == *actions/runs* || "$1 $2" == "run list" ]] && mkdir "$T/first" 2>/dev/null; then
  for _ in $(seq 200); do [ -e "$T/go" ] && break; /bin/sleep 0.05; done
fi
exec "$T/bin/gh.real" "$@"
SH
  chmod +x "$T/bin/gh"
  (run_check 12; echo "$CODE $OUT" >"$T/first.out") &
  for _ in $(seq 200); do [ -d "$T/first" ] && break; /bin/sleep 0.05; done
  [ -d "$T/first" ] || fail "the first check never read CI"
  flock -n "$T/state/merge-train/o_r/lock" true || fail "the first check still holds the lock while it reads CI"
  run_check 12
  : >"$T/go"
  wait
  [ "$CODE" = 0 ] && [ "$OUT" = "merge #12 sha12" ] || fail "second: exit $CODE: $OUT"
  [ "$(cat "$T/first.out")" = "0 merge #12 sha12" ] || fail "first: $(cat "$T/first.out")"
}

# A copy of the skill whose forge answers `pr view` with labels no one can read.
copy_skill_with_unreadable_labels() {
  copy_skill_with_failing_forge "no such"
  local real=$(cd "$(dirname "$CASES")/../scripts/bin" && pwd)/forge
  cat >"$T/copy/scripts/bin/forge" <<SH
#!/bin/bash
[[ "\$1 \$2" == "pr view" && "\$*" == *labels* ]] || exec "$real" "\$@"
"$real" "\$@" | jq -c '.labels = null'
SH
}

test_the_gate_stops_on_labels_it_cannot_read() {
  setup_gate
  ready_pr 12 fix-typo
  # Red CI too: without the guard the gate would answer not-ready (1).
  echo '[]' >"$T/gh/runs.json"
  copy_skill_with_unreadable_labels
  run_gate 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  queued && fail "queued it"
  true
}

test_merge_check_stops_on_labels_it_cannot_read() {
  setup_gate
  ready_pr 12 fix-typo
  copy_skill_with_unreadable_labels
  # A stale approval too: without the guard the check would relabel the PR and answer held (1).
  run_check --approved 000000000000 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  grep -q '^pr edit ' "$T/gh.log" && fail "went on past the unreadable labels"
  true
}

test_merge_check_recognizes_merged_and_refuses_draft_or_closed() {
  setup_gate
  jq '.state = "MERGED"' "$T/gh/view-12.json" >"$T/v" && mv "$T/v" "$T/gh/view-12.json"
  run_check 12
  [ "$CODE" = 0 ] && [ "$OUT" = "merged #12" ] || fail "merged: exit $CODE: $OUT"
  jq '.state = "OPEN" | .isDraft = true' "$T/gh/view-12.json" >"$T/v" && mv "$T/v" "$T/gh/view-12.json"
  run_check 12
  [ "$CODE" = 1 ] && [ "$OUT" = "held #12: it is a draft" ] || fail "draft: exit $CODE: $OUT"
  jq '.state = "CLOSED" | .isDraft = false' "$T/gh/view-12.json" >"$T/v" && mv "$T/v" "$T/gh/view-12.json"
  run_check 12
  [ "$CODE" = 1 ] && [ "$OUT" = "held #12: it is closed" ] || fail "closed: exit $CODE: $OUT"
  merged && fail "the check merged"
  true
}

test_merge_check_holds_a_labelled_pr_and_says_why() {
  setup_gate
  for label in on-hold merge-later On-Hold; do
    ready_pr 12 fix-typo "$label"
    run_check 12
    [ "$CODE" = 1 ] || fail "$label: exit $CODE, not held (1): $OUT"
    [[ $OUT == "held #12: "*"${label,,}"* ]] || fail "$label: stdout: $OUT"
  done
  ready_pr 12 fix-typo needs-human
  run_check 12
  [ "$CODE" = 1 ] && [[ $OUT == "held #12: needs-human on the PR; run your verify round on change "* ]] || fail "PR hold: exit $CODE: $OUT"
  ready_pr 12
  echo '{"labels":[{"name":"needs-human"}]}' >"$T/gh/issue-7.json"
  run_check 12
  [ "$CODE" = 1 ] && [[ $OUT == "held #12: needs-human on issue #7; run your verify round on change "*"nothing was merged" ]] || fail "spec issue: exit $CODE: $OUT"
  echo '{"labels":[]}' >"$T/gh/issue-7.json"
  run_check 12
  [ "$CODE" = 0 ] && [ "$OUT" = "merge #12 sha12" ] || fail "label removed: exit $CODE: $OUT"
}

test_merge_check_reports_a_forge_failure_as_no_answer() {
  setup_gate
  touch "$T/gh/fail-view"
  run_check 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  run_check
  [ "$CODE" = 2 ] || fail "no argument: exit $CODE: $OUT"
}

# --- Tests for the #788 review fixes on merge-check.sh ---

# A copy of the skill beside a forge that fails a given command, as test_the_gate_queues_nothing_when_the_repos_files_cannot_be_named does.
copy_skill_with_failing_forge() {
  local fail_cmd="$1"
  local real=$(cd "$(dirname "$GATE")/../../../scripts/bin" && pwd)/forge
  mkdir -p "$T/copy/skills/pibbi/merge-train" "$T/copy/skills/pibbi/shippediduda" "$T/copy/scripts/bin"
  cp "$(dirname "$GATE")"/*.sh "$T/copy/skills/pibbi/merge-train/"
  cp "$(dirname "$GATE")/../shippediduda/"*.sh "$T/copy/skills/pibbi/shippediduda/"
  printf '#!/bin/bash\n[ "$1 $2" != "%s" ] || exit 1\nexec "%s" "$@"\n' "$fail_cmd" "$real" >"$T/copy/scripts/bin/forge"
  chmod +x "$T/copy/scripts/bin/forge"
  GATE="$T/copy/skills/pibbi/merge-train/ready-gate.sh"
}

test_merge_check_unreadable_repo_exits_2() {
  setup_gate
  copy_skill_with_failing_forge "repo view"
  run_check 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"not a GitHub or Gitea repo checkout"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged"
  true
}

test_merge_check_missing_repo_key_exits_2() {
  setup_gate
  copy_skill_with_failing_forge "repo key"
  run_check 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot work out what o/r's files are named by"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged"
  true
}

test_merge_check_unreadable_labels_exit_2() {
  setup_gate
  # The forge normalizes null labels to [], so test hold_labels directly with malformed input:
  # unreadable labels must stop (return 2), not pass as empty.
  local lib="$PWD/skills/pibbi/merge-train/pr-lib.sh"
  cat >"$T/label-test.sh" <<'EOF'
set -u
repo=o/r
. "$1"
# Expected jq diagnostics stay in the test temp dir; valid calls still expose unexpected stderr.
hold_labels '{"labels": null}' 2>"$T/label-null.stderr"; [ $? -eq 2 ] || exit 1
hold_labels 'not json' 2>"$T/label-malformed.stderr"; [ $? -eq 2 ] || exit 1
out=$(hold_labels '{"labels": []}'); [ $? -eq 0 ] && [ -z "$out" ] || exit 1
out=$(hold_labels '{"labels": [{"name": "on-hold"}]}'); [ $? -eq 0 ] && [ "$out" = "on-hold" ] || exit 1
EOF
  bash "$T/label-test.sh" "$lib" || fail "hold_labels did not fail closed on unreadable labels"
  true
}

test_merge_check_unreadable_issue_exits_2() {
  setup_gate
  closes 7
  touch "$T/gh/fail-issue"
  run_check 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot read issue #7"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged past an unreadable issue"
  true
}

test_merge_check_state_dir_failure_exits_2() {
  setup_gate
  mkdir -p "$T/state/merge-train" && : >"$T/state/merge-train/o_r"
  run_check 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot read the merge-train state"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged"
  true
}

test_merge_check_lock_failure_exits_2() {
  setup_gate
  mkdir -p "$T/state/merge-train/o_r/lock"
  run_check 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot read the merge-train lock"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged"
  true
}

test_merge_check_red_ci_holds() {
  setup_gate
  echo '[{"databaseId":1,"workflowName":"CI","status":"completed","conclusion":"failure","createdAt":"2026-12-20T10:00:00Z"}]' >"$T/gh/runs.json"
  run_check 12
  [ "$CODE" = 1 ] || fail "exit $CODE, not held (1): $OUT"
  [[ $OUT == *"CI is not green"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged a red PR"
  true
}

test_merge_check_pending_ci_holds() {
  setup_gate
  echo '[{"databaseId":1,"workflowName":"CI","status":"in_progress","conclusion":null,"createdAt":"2026-12-20T10:00:00Z"}]' >"$T/gh/runs.json"
  run_check 12
  [ "$CODE" = 1 ] || fail "exit $CODE, not held (1): $OUT"
  [[ $OUT == *"CI is not green"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged a pending PR"
  true
}

test_merge_check_missing_ci_holds() {
  setup_gate
  echo '[]' >"$T/gh/runs.json"
  run_check 12
  [ "$CODE" = 1 ] || fail "exit $CODE, not held (1): $OUT"
  [[ $OUT == *"CI is not green"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged a PR with no CI"
  true
}

test_merge_check_bad_approved_arg_exits_2() {
  setup_gate
  for id in "" 12 xyz abc123; do
    run_check --approved "$id" 12
    [ "$CODE" = 2 ] || fail "took '$id' for a change: $CODE: $OUT"
  done
  run_check --approved
  [ "$CODE" = 2 ] || fail "no value: $CODE: $OUT"
  merged && fail "merged with a bad --approved"
  true
}


# --- Approval tests for merge-check.sh (should-fix: approval tied to commit) ---

# Extract the change id from a merge-check needs-human hold message.
change_from_hold() {
  [[ $OUT =~ on\ change\ ([0-9a-f]{12}), ]] || fail "no change id in hold: $OUT"
  echo "${BASH_REMATCH[1]}"
}

test_merge_check_approval_records_and_prevents_relabel_loop() {
  setup_gate
  patch '@@ -1 +1 @@' '+a'
  # Step 1: needs-human on the PR, merge-check holds and names the change.
  ready_pr 12 spec/7-thing needs-human
  run_check 12
  [ "$CODE" = 1 ] || fail "not held: $CODE: $OUT"
  local change=$(change_from_hold)
  # Step 2: the verify round approves; the label comes off, --approved records the change.
  ready_pr 12 spec/7-thing
  run_check --approved "$change" 12
  [ "$CODE" = 0 ] && [[ $OUT == "merge #12 "* ]] || fail "not merged after approval: $CODE: $OUT"
  [ -f "$T/state/merge-train/o_r/approved-12" ] || fail "approval not recorded"
  # Step 3: a later run with no --approved still matches: no relabel loop.
  : >"$T/gh.log"
  run_check 12
  [ "$CODE" = 0 ] && [[ $OUT == "merge #12 "* ]] || fail "approval lost on rerun: $CODE: $OUT"
  grep -q 'pr edit 12 --add-label needs-human' "$T/gh.log" && fail "relabelled a matching approval"
  true
}

test_merge_check_changed_diff_after_approval_relabels() {
  setup_gate
  patch '@@ -1 +1 @@' '+a'
  ready_pr 12 spec/7-thing needs-human
  run_check 12
  [ "$CODE" = 1 ] || fail "not held: $CODE: $OUT"
  local change=$(change_from_hold)
  ready_pr 12 spec/7-thing
  run_check --approved "$change" 12
  [ "$CODE" = 0 ] || fail "not merged after approval: $CODE: $OUT"
  # New work changes the diff: the approval no longer matches, needs-human goes back on.
  patch '@@ -1 +1 @@' '+b'
  : >"$T/gh.log"
  run_check 12
  [ "$CODE" = 1 ] && [[ $OUT == *"needs-human"* ]] || fail "changed diff not held: $CODE: $OUT"
  grep -q 'pr edit 12 --add-label needs-human' "$T/gh.log" || fail "needs-human not put back: $(cat "$T/gh.log")"
  merged && fail "merged unseen work"
  true
}

test_merge_check_approval_survives_merging_the_base() {
  setup_gate
  patch '@@ -1,2 +1,2 @@' ' same' '-old' '+new'
  ready_pr 12 spec/7-thing needs-human
  run_check 12
  [ "$CODE" = 1 ] || fail "not held: $CODE: $OUT"
  local change=$(change_from_hold)
  ready_pr 12 spec/7-thing
  run_check --approved "$change" 12
  [ "$CODE" = 0 ] || fail "not merged after approval: $CODE: $OUT"
  # Merging the base moves the line numbers but not the PR's own diff: the approval still matches.
  patch '@@ -9,2 +9,2 @@ moved' ' same' '-old' '+new'
  : >"$T/gh.log"
  run_check 12
  [ "$CODE" = 0 ] && [[ $OUT == "merge #12 "* ]] || fail "approval lost on base merge: $CODE: $OUT"
  grep -q 'pr edit 12 --add-label needs-human' "$T/gh.log" && fail "relabelled after base merge"
  true
}

# --- Tests for the #788 review round 2 StandardsReviewer findings ---

# Finding 1: ci-green.sh exit 2 (forge error) must stay exit 2, not be conflated with exit 1 (CI not green).
test_merge_check_ci_green_forge_failure_exits_2() {
  setup_gate
  touch "$T/gh/fail-runs"
  run_check 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot list runs"* ]] || fail "stdout/stderr does not say why: $OUT"
  [[ $OUT == *"CI is not green"* ]] && fail "reported held for a forge error: $OUT"
  merged && fail "the check merged"
  true
}

# Finding 2: change_of failure inside the --approved block (merge-check.sh line 54).
test_merge_check_approval_change_unreadable_exits_2() {
  setup_gate
  patch '@@ -1 +1 @@' '+a'
  ready_pr 12 spec/7-thing needs-human
  run_check 12
  [ "$CODE" = 1 ] || fail "not held: $CODE: $OUT"
  local change=$(change_from_hold)
  ready_pr 12 spec/7-thing
  : >"$T/gh/fail-files"
  run_check --approved "$change" 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot read #12's change"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged"
  true
}

# Finding 3: approval-record write/mkdir failure (merge-check.sh line 57).
test_merge_check_approval_record_failure_exits_2() {
  setup_gate
  patch '@@ -1 +1 @@' '+a'
  ready_pr 12 spec/7-thing needs-human
  run_check 12
  [ "$CODE" = 1 ] || fail "not held: $CODE: $OUT"
  local change=$(change_from_hold)
  ready_pr 12 spec/7-thing
  # A directory where the approval file goes makes the write fail.
  mkdir -p "$T/state/merge-train/o_r/approved-12"
  run_check --approved "$change" 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot record #12's approval"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged"
  true
}

# Finding 4: pr edit --add-label needs-human relabel failure (merge-check.sh line 59).
test_merge_check_relabel_failure_exits_2() {
  setup_gate
  patch '@@ -1 +1 @@' '+a'
  ready_pr 12 spec/7-thing needs-human
  run_check 12
  [ "$CODE" = 1 ] || fail "not held: $CODE: $OUT"
  local change=$(change_from_hold)
  ready_pr 12 spec/7-thing
  # New work changes the diff, so the approval no longer matches and needs-human goes back on.
  patch '@@ -1 +1 @@' '+b'
  : >"$T/gh/fail-edit"
  run_check --approved "$change" 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot label #12 needs-human"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged"
  true
}

# Finding 5: change_of failure in the flagged needs-human block (merge-check.sh line 66).
test_merge_check_needs_human_change_unreadable_exits_2() {
  setup_gate
  ready_pr 12 spec/7-thing needs-human
  : >"$T/gh/fail-files"
  run_check 12
  [ "$CODE" = 2 ] || fail "exit $CODE, not 2: $OUT"
  [[ $OUT == *"cannot read #12's change"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged"
  true
}

# Finding 6: needs_human's own label parser (pr-lib.sh line 34) must fail closed, not just hold_labels.
test_merge_check_needs_human_label_parser_exits_2() {
  setup_gate
  local lib="$PWD/skills/pibbi/merge-train/pr-lib.sh"
  # A stub forge that answers pr view with no closing issues.
  cat >"$T/bin/forge" <<'EOF'
#!/bin/bash
case "$1 $2" in
  "pr view") echo '{}' ;;
  *) echo "unexpected forge call: $*" >&2; exit 1 ;;
esac
EOF
  chmod +x "$T/bin/forge"
  cat >"$T/nh-test.sh" <<'EOF'
set -u
repo=o/r
errors="$T/nh-errors"
. "$1"
forge="$T/bin/forge"
# The PR-label jq parser must fail closed on unreadable labels, not pass as empty.
out=$(needs_human 12 '{"labels": null, "headRefName": "fix-typo", "closingIssuesReferences": []}' 2>"$T/nh-null.stderr")
[ $? -eq 2 ] || exit 1
out=$(needs_human 12 '{"labels": "malformed", "headRefName": "fix-typo", "closingIssuesReferences": []}' 2>"$T/nh-str.stderr")
[ $? -eq 2 ] || exit 1
# A valid view with no needs-human label still passes as empty.
out=$(needs_human 12 '{"labels": [], "headRefName": "fix-typo", "closingIssuesReferences": []}')
[ $? -eq 0 ] && [ -z "$out" ] || exit 1
EOF
  bash "$T/nh-test.sh" "$lib" || fail "needs_human did not fail closed on unreadable labels"
  true
}

# Finding 7: mixed-case issue label (Needs-Human) matches the grep -iqx path (pr-lib.sh line 38).
test_merge_check_mixed_case_issue_label_needs_human() {
  setup_gate
  ready_pr 12
  closes 7
  echo '{"labels":[{"name":"Needs-Human"}]}' >"$T/gh/issue-7.json"
  run_check 12
  [ "$CODE" = 1 ] || fail "exit $CODE, not held (1): $OUT"
  [[ $OUT == *"needs-human on issue #7"* ]] || fail "stdout: $OUT"
  merged && fail "the check merged past a mixed-case needs-human issue label"
  true
}
