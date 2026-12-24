# Cases for test/ready-gate.test.ts: the merge-train skill's ready gate decides what happens to a ready PR.
# Each test_ function runs in its own bash with $T a fresh temp dir and $GATE the script.
export GH_REST="${CASES%/*}/gh-rest.sh"

fail() { echo "FAIL: $*" >&2; exit 1; }

# A fake gh answering from fixtures in $T/gh (view-N.json, settings.json, runs.json, threads.json, files-N.txt, issue-N.json,
# issue-OWNER_REPO-N.json for -R OWNER/REPO),
# applying -q/--jq as gh does, and logging every call to $T/gh.log. herr-nilsson-r's inbox is claimed, so
# mail.sh delivers there; a fake herdr logs to $T/herdr.log, a fake sleep logs to $T/sleep.log and returns at once.
# view-N.later.json replaces view-N.json after the first view that asks for `mergeable`, as GitHub computes it late.
setup_gate() {
  mkdir -p "$T/bin" "$T/gh" "$T/agent/herr-nilsson" "$T/state/herr-nilsson/mail/herr-nilsson-r/"{tmp,new,cur}
  echo w1:p1 >"$T/state/herr-nilsson/mail/herr-nilsson-r/pane"
  mkdir -p "$T/state/herr-nilsson/mail-ids" && echo 0 >"$T/state/herr-nilsson/mail-ids/last" # ids from q1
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
  printf '#!/bin/bash\necho "$*" >>"$T/herdr.log"\n' >"$T/bin/herdr"
  printf '#!/bin/bash\necho "$*" >>"$T/sleep.log"\n' >"$T/bin/sleep"
  chmod +x "$T/bin/gh" "$T/bin/herdr" "$T/bin/sleep"
  auto_merge true
  ready_pr 12
  mode all
}

# mode M: the decisions file's merge mode
mode() { echo "{\"version\":1,\"merge_mode\":{\"mode\":\"$1\",\"set_at\":\"2026-12-20\"}}" >"$T/agent/herr-nilsson/o_r.decisions.json"; }

# ready_pr N [branch] [label…]: PR N, mergeable into main, CI green on its head, no unresolved thread, touching docs/a.md
ready_pr() {
  local n=$1 branch=${2:-spec/7-thing}
  shift $(($# < 2 ? $# : 2))
  jq -n --argjson n "$n" --arg b "$branch" --args '{number: $n, title: "Thing", url: "https://github.com/o/r/pull/\($n)",
    headRefOid: "sha\($n)", headRefName: $b, baseRefName: "main", isDraft: false, mergeable: "MERGEABLE",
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
  OUT=$(cd "$T" && PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" PI_CODING_AGENT_DIR="$T/agent" bash "$GATE" "$@" 2>&1)
  CODE=$?
}

inbox() { cat "$T/state/herr-nilsson/mail/herr-nilsson-r/new/"*.msg 2>/dev/null; }
queued() { grep -q '^pr merge 12 --squash --auto --subject ' "$T/gh.log"; }

test_queues_a_green_pr_under_all() {
  setup_gate
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  queued || fail "did not queue #12: $(cat "$T/gh.log")"
  [[ $OUT == "queued #12"* ]] || fail "stdout: $OUT"
  [ -z "$(inbox)" ] || fail "mailed herr-nilsson: $(inbox)"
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

test_asks_herr_nilsson_under_none() {
  setup_gate
  mode none
  run_gate 12
  [ "$CODE" = 3 ] || fail "exit $CODE, not decide (3): $OUT"
  queued && fail "queued #12 under none"
  [[ $OUT == "decide #12: asked herr-nilsson-r as q1 "* ]] || fail "stdout: $OUT"
  inbox | grep -q '^decide q1: merge #12?' || fail "no decide mail: $(inbox)"
}

test_no_decisions_file_counts_as_none() {
  setup_gate
  rm "$T/agent/herr-nilsson/o_r.decisions.json"
  run_gate 12
  [ "$CODE" = 3 ] || fail "exit $CODE, not decide (3): $OUT"
  queued && fail "queued #12 with no merge mode"
  true
}

test_asks_for_a_risky_pr_under_safe_only() {
  setup_gate
  mode safe-only
  printf '%s\n' docs/a.md db/migrations/0042_add_col.sql >"$T/gh/files-12.txt"
  run_gate 12
  [ "$CODE" = 3 ] || fail "exit $CODE, not decide (3): $OUT"
  queued && fail "queued a migration under safe-only"
  inbox | grep -q '^decide q[0-9]*: merge #12?.*db/migrations/0042_add_col.sql' || fail "decide mail lacks the risky path: $(inbox)"
}

test_queues_a_docs_only_pr_under_safe_only() {
  setup_gate
  mode safe-only
  printf '%s\n' docs/a.md README.md >"$T/gh/files-12.txt"
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  queued || fail "did not queue a docs-only PR"
}

test_every_built_in_risky_path_is_risky_under_safe_only() {
  setup_gate
  mode safe-only
  local f
  for f in src/Migrations/20261220_Init.cs .github/workflows/ci.yml infra/main.tf deploy/app.yaml Dockerfile \
    package.json bun.lock go.sum src/Api/Api.csproj src/auth/login.ts config/secrets.yaml .env.production; do
    echo "$f" >"$T/gh/files-12.txt"
    : >"$T/gh.log"
    run_gate 12
    [ "$CODE" = 3 ] || fail "$f: exit $CODE, not decide (3): $OUT"
  done
}

test_routes_needs_human_on_the_spec_to_verify_whatever_the_mode() {
  setup_gate
  echo '{"labels":[{"name":"needs-human"}]}' >"$T/gh/issue-7.json"
  run_gate 12
  [ "$CODE" = 4 ] || fail "exit $CODE, not verify (4): $OUT"
  queued && fail "queued a needs-human PR"
  [[ $OUT == "verify #12"* ]] || fail "stdout: $OUT"
  [ -z "$(inbox)" ] || fail "mailed herr-nilsson: $(inbox)"
}

test_routes_needs_human_on_the_pr_or_a_closed_issue_to_verify() {
  setup_gate
  ready_pr 12 fix-typo needs-human
  run_gate 12
  [ "$CODE" = 4 ] || fail "PR label: exit $CODE, not verify (4): $OUT"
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

test_yes_overrides_the_mode() {
  setup_gate
  mode none
  run_gate --yes 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  queued || fail "--yes did not queue #12"
  [ -z "$(inbox)" ] || fail "mailed herr-nilsson: $(inbox)"
}

test_yes_does_not_pass_needs_human_or_a_red_pr() {
  setup_gate
  ready_pr 12 spec/7-thing needs-human
  run_gate 12 --yes
  [ "$CODE" = 4 ] || fail "needs-human: exit $CODE, not verify (4): $OUT"
  ready_pr 12
  threads false
  run_gate --yes 12
  [ "$CODE" = 1 ] || fail "open thread: exit $CODE, not not-ready (1): $OUT"
  queued && fail "--yes queued past needs-human or a red PR"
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
    PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" PI_CODING_AGENT_DIR="$T/agent" bash "$(dirname "$GATE")/merge-train.sh" --once >"$T/train.log" 2>&1
  done
  [ "$(inbox | grep -c 'merged #12')" = 1 ] || fail "merge not reported once: $(inbox) $(cat "$T/train.log")"
}

test_the_train_mails_from_herr_nilssons_own_pane_as_code_does() {
  setup_gate
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  echo '[]' >"$T/gh/prs.json"
  jq '.state = "MERGED"' "$T/gh/view-12.json" >"$T/gh/v" && mv "$T/gh/v" "$T/gh/view-12.json"
  HERDR_PANE_ID=w1:p1 PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" PI_CODING_AGENT_DIR="$T/agent" bash "$(dirname "$GATE")/merge-train.sh" --notify worker --once >"$T/train.log" 2>&1
  grep -q 'agent prompt worker from merge-train (.*): merged #12' "$T/herdr.log" || fail "not told: $(cat "$T/herdr.log" "$T/train.log")"
}

test_a_marker_that_cannot_be_written_warns_but_the_pr_stays_queued() {
  setup_gate
  touch "$T/state/merge-train"
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  [[ $OUT == *"its merge may go unreported"*"queued #12"* ]] || fail "no warning: $OUT"
}

test_a_pr_that_is_not_queued_leaves_no_marker() {
  setup_gate
  mode none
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

# hold LINE…: herr-nilsson's standing orders, one line each
hold() { printf '%s\n' "- rule: hold: is a word here too" "$@" >"$T/agent/herr-nilsson/o_r.orders.md"; }

test_holds_a_pr_touching_a_held_path_and_prints_the_reason_whatever_the_mode() {
  setup_gate
  hold "- hold: infra/** k8s/** no applies before the prod release"
  printf '%s\n' docs/a.md k8s/apps/x.yaml >"$T/gh/files-12.txt"
  for m in all none safe-only; do
    mode $m
    run_gate 12
    [ "$CODE" = 5 ] || fail "exit $CODE, not held (5) under $m: $OUT"
    [[ $OUT == "held #12: "*"no applies before the prod release"* ]] || fail "stdout: $OUT"
  done
  queued && fail "queued a held PR"
  [ -z "$(inbox)" ] || fail "mailed herr-nilsson: $(inbox)"
}

test_a_hold_leaves_other_paths_alone_and_yes_overrides_it() {
  setup_gate
  hold "- hold: infra/** no applies" "- hold: apps/web/ frozen for the demo"
  echo apps/website/a.ts >"$T/gh/files-12.txt"
  run_gate 12
  [ "$CODE" = 0 ] || fail "held a PR outside the paths ($CODE): $OUT"
  echo infra/a.tf >"$T/gh/files-12.txt"
  run_gate --yes 12
  [ "$CODE" = 0 ] || fail "--yes did not override the hold ($CODE): $OUT"
}

test_standing_orders_with_no_hold_line_hold_nothing() {
  setup_gate
  hold
  run_gate 12
  [ "$CODE" = 0 ] || fail "exit $CODE: $OUT"
}

test_a_holds_globs_cover_directories_any_depth_and_single_files() {
  setup_gate
  while read -r file globs; do
    hold "- hold: $globs waits for David"
    echo "$file" >"$T/gh/files-12.txt"
    run_gate 12
    [ "$CODE" = 5 ] || fail "'$globs' did not hold $file ($CODE): $OUT"
  done <<'EOF'
apps/web/src/a.ts apps/web/
apps/web/src/a.ts apps/web
a/deep/main.tf *.tf
main.tf **/*.tf
infra/main.tf infra/**/main.tf
migrations/1.sql **/migrations/
infra/secrets/a infra/**/secrets/
infra/a.tf /infra/**
infra/a.tf ./infra/
apps/db/migrations/1.sql **/migrations/**/*.sql
migrations/1.sql **/migrations/**/*.sql
infra/a.tf docs/** /infra
infra/a.tf infra/**:
app/[slug]/page.tsx app/[slug]/**
apps/web/app/(auth)/page.tsx apps/web/**/(auth)/**
bun.lock docs/**, `bun.lock`
EOF
}

test_a_hold_covers_the_old_path_of_a_renamed_file() {
  setup_gate
  hold "- hold: infra/** no applies"
  echo "docs/main.tf infra/main.tf" >"$T/gh/files-12.txt"
  run_gate 12
  [ "$CODE" = 5 ] || fail "a file moved out of infra/ got through ($CODE): $OUT"
}

test_a_hold_stops_the_gate_when_the_files_cannot_all_be_listed() {
  setup_gate
  hold "- hold: infra/** no applies"
  touch "$T/gh/fail-files"
  run_gate 12
  [ "$CODE" = 2 ] || fail "exit $CODE with no file list: $OUT"
  rm "$T/gh/fail-files"
  view=$(jq '.changedFiles = 3001' "$T/gh/view-12.json") && echo "$view" >"$T/gh/view-12.json"
  run_gate 12
  [ "$CODE" = 2 ] || fail "exit $CODE with a cut file list: $OUT"
  queued && fail "queued #12"
  true
}

test_a_hold_it_cannot_read_a_path_from_holds_every_pr() {
  setup_gate
  for line in "everything until the release is out" "" "{infra,k8s}/** no applies" "infra/**,k8s/** no applies" "infra/**;k8s/** no applies" "app/\\[slug\\]/** frozen" '"infra/**" no applies' "/ frozen"; do
    hold "- hold: $line"
    run_gate 12
    [ "$CODE" = 5 ] || fail "'$line' let #12 through ($CODE): $OUT"
  done
  hold "- hold: infra/** no applies"
  chmod 000 "$T/agent/herr-nilsson/o_r.orders.md"
  run_gate 12
  [ "$CODE" = 2 ] || fail "unreadable orders let #12 through ($CODE): $OUT"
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

test_an_approval_stops_at_a_hold_and_queues_once_it_is_lifted() {
  setup_gate
  hold "- hold: infra/** no applies"
  echo infra/a.tf >"$T/gh/files-12.txt"
  verify_round
  for m in none safe-only; do
    mode $m
    run_gate --approved "$ID" 12
    [ "$CODE" = 5 ] || fail "an approval passed a hold under $m ($CODE): $OUT"
    [[ $OUT == "held #12: hold: infra/** no applies; its approval is kept, "* ]] || fail "stdout: $OUT"
  done
  queued && fail "queued a held PR"
  run_gate 12
  [ "$CODE" = 5 ] || fail "a kept approval passed a hold ($CODE): $OUT"
  hold
  run_gate 12
  [ "$CODE" = 0 ] && queued || fail "not queued once the hold was lifted ($CODE): $OUT"
  [ -z "$(inbox)" ] || fail "asked again: $(inbox)"
}

test_new_work_after_an_approval_needs_a_new_verify_round_in_every_mode() {
  setup_gate
  for m in all safe-only none; do
    for new in ' same|-old|+new|+more' '-old|+new| same'; do
      mode $m
      hold "- hold: docs/ frozen"
      patch '@@ -1,2 +1,2 @@' ' same' '-old' '+new'
      verify_round
      run_gate --approved "$ID" 12
      [ "$CODE" = 5 ] || fail "exit $CODE, not 5: $OUT"
      hold
      IFS='|' read -ra lines <<<"$new"
      patch '@@ -1,2 +1,2 @@' "${lines[@]}"
      : >"$T/gh.log"
      threads false
      run_gate 12
      [ "$CODE" = 1 ] && relabelled || fail "a red PR kept an old approval under $m ($CODE): $OUT"
      threads true
      jq '.labels = [{name: "needs-human"}]' "$T/gh/view-12.json" >"$T/v" && cp "$T/v" "$T/gh/view-12.json"
      run_gate 12
      [ "$CODE" = 4 ] || fail "new work was not verified under $m ($CODE): $OUT"
      queued && fail "queued unverified work under $m"
      unlabel
    done
  done
}

test_an_approval_covers_what_the_round_started_on_not_what_was_pushed_since() {
  setup_gate
  patch '@@ -1 +1 @@' '+a'
  verify_round
  patch '@@ -1 +1 @@' '+b'
  run_gate --approved "$ID" 12
  [ "$CODE" = 4 ] && relabelled || fail "approved work pushed during the round ($CODE): $OUT"
  [[ $OUT == *"not the change the user approved"* ]] || fail "stdout: $OUT"
  queued && fail "queued it"
  true
}

test_a_gate_run_during_the_round_does_not_move_its_approval_to_new_work() {
  setup_gate
  patch '@@ -1 +1 @@' '+a'
  verify_round
  old=$ID
  patch '@@ -1 +1 @@' '+b'
  verify_round
  run_gate --approved "$old" 12
  [ "$CODE" = 4 ] && relabelled || fail "an approval of the old change passed ($CODE): $OUT"
  unlabel
  run_gate --approved "$ID" 12
  [ "$CODE" = 0 ] || fail "the new round's approval did not queue it ($CODE): $OUT"
}

test_new_work_after_a_pull_from_the_train_needs_a_new_verify_round() {
  setup_gate
  patch '@@ -1 +1 @@' '+a'
  verify_round
  run_gate --approved "$ID" 12
  [ "$CODE" = 0 ] || fail "not queued ($CODE): $OUT"
  mode none
  run_gate 12
  [ "$CODE" = 0 ] || fail "asked again for an approved change ($CODE): $OUT"
  mode all
  patch '@@ -1 +1 @@' '+b'
  for by in "" --yes; do
    run_gate $by 12
    [ "$CODE" = 4 ] && relabelled || fail "queued a fix the user never saw, $by ($CODE): $OUT"
  done
}

test_an_approval_survives_a_red_check_and_merging_the_base() {
  setup_gate
  mode none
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
    run_gate --approved $id 12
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

# ordered: the standing orders put PR 9, open and sharing docs/a.md, before PR 12
ordered() {
  ready_pr 9 feat/9
  jq '.state = "OPEN" | .isDraft = false | .mergeable = "MERGEABLE"' "$T/gh/view-9.json" >"$T/v" && mv "$T/v" "$T/gh/view-9.json"
  printf '%s\n' '- order: #9 #12 docs' >"$T/agent/herr-nilsson/o_r.orders.md"
}
note() { cat "$T/state/merge-train/o_r/waiting-12" 2>/dev/null; }

test_waits_for_its_turn_in_a_merge_order_and_notes_it() {
  setup_gate
  ordered
  mode none
  run_gate 12
  [ "$CODE" = 6 ] || fail "exit $CODE, not waiting (6): $OUT"
  [ "$OUT" = "waiting #12: after #9 (shares docs/a.md); nothing was queued" ] || fail "said: $OUT"
  queued && fail "queued a PR before its turn"
  [ -z "$(inbox)" ] || fail "asked before its turn: $(inbox)"
  [ "$(note)" = "after #9 (shares docs/a.md)" ] || fail "note: $(note)"
}

test_yes_passes_a_merge_order_and_drops_the_note() {
  setup_gate
  ordered
  run_gate 12
  run_gate --yes 12
  [ "$CODE" = 0 ] || fail "exit $CODE, not queued (0): $OUT"
  queued || fail "did not queue"
  [ -z "$(note)" ] || fail "kept the note: $(note)"
}

test_an_approval_does_not_pass_a_merge_order() {
  setup_gate
  ordered
  echo docs/a.md >"$T/gh/files-12.txt"
  run_gate 12
  : >"$T/gh.log"
  echo '{"labels":[{"name":"needs-human"}]}' >"$T/gh/issue-7.json"
  run_gate 12
  [ "$CODE" = 4 ] || fail "exit $CODE, not verify (4): $OUT"
  [ -z "$(note)" ] || fail "a verify run kept the note"
  local change
  change=$(sed -nE 's/.* on change ([0-9a-f]+),.*/\1/p' <<<"$OUT")
  echo '{"labels":[]}' >"$T/gh/issue-7.json"
  run_gate --approved "$change" 12
  [ "$CODE" = 6 ] || fail "exit $CODE, not waiting (6): $OUT"
  [ "$OUT" = "waiting #12: after #9 (shares docs/a.md); its approval is kept, nothing was queued" ] || fail "said: $OUT"
}

test_a_merge_order_that_cannot_be_judged_queues_nothing() {
  setup_gate
  ordered
  touch "$T/gh/fail-files"
  run_gate 12
  [ "$CODE" = 2 ] || fail "exit $CODE: $OUT"
  queued && fail "queued without knowing the order"
  true
}

# noted_before: a merge-order wait of #12 an earlier run noted
noted_before() {
  mkdir -p "$T/state/merge-train/o_r"
  echo 'after #9 (shares docs/a.md)' >"$T/state/merge-train/o_r/waiting-12"
}

test_a_run_without_an_outcome_keeps_the_note() {
  setup_gate
  noted_before
  : >"$T/gh/fail-view"
  run_gate 12
  [ "$CODE" = 2 ] && [ -n "$(note)" ] || fail "a failed run (exit $CODE) dropped the note"
  rm "$T/gh/fail-view"
  : >"$T/gh/fail-merge"
  run_gate --yes 12
  [ "$CODE" = 2 ] && [ -n "$(note)" ] || fail "a failed merge (exit $CODE) dropped the note"
}

test_a_yes_run_that_does_not_queue_keeps_the_note() {
  setup_gate
  noted_before
  threads true false
  run_gate --yes 12
  [ "$CODE" = 1 ] && [ -n "$(note)" ] || fail "not-ready: exit $CODE, note '$(note)'"
  threads true true
  ready_pr 12 spec/7-thing needs-human
  run_gate --yes 12
  [ "$CODE" = 4 ] && [ -n "$(note)" ] || fail "verify: exit $CODE, note '$(note)'"
}

test_an_outcome_its_owner_saw_drops_the_note() {
  setup_gate
  noted_before
  threads true false
  run_gate 12
  [ "$CODE" = 1 ] && [ -z "$(note)" ] || fail "not-ready: exit $CODE, note '$(note)'"
  noted_before
  threads true true
  mode none
  run_gate 12
  [ "$CODE" = 3 ] && [ -z "$(note)" ] || fail "decide: exit $CODE, note '$(note)'"
  noted_before
  echo '- hold: docs/** wait' >"$T/agent/herr-nilsson/o_r.orders.md"
  run_gate 12
  [ "$CODE" = 5 ] && [ -z "$(note)" ] || fail "held: exit $CODE, note '$(note)'"
  noted_before
  ready_pr 12 spec/7-thing needs-human
  run_gate 12
  [ "$CODE" = 4 ] && [ -z "$(note)" ] || fail "verify: exit $CODE, note '$(note)'"
}

test_says_so_when_it_cannot_note_the_wait() {
  setup_gate
  ordered
  mkdir -p "$T/state/merge-train/o_r/waiting-12"
  run_gate 12
  [ "$CODE" = 2 ] && [[ $OUT == *"cannot note #12's wait"* ]] || fail "exit $CODE: $OUT"
}

test_names_the_command_for_unread_mail_instead_of_asking() {
  setup_gate
  mode none
  mkdir -p "$T/state/herr-nilsson/mail/spec7-owner/"{tmp,new,cur} "$T/state/merge-train/o_r"
  echo w1:p7 >"$T/state/herr-nilsson/mail/spec7-owner/pane"
  echo 'from herr-nilsson: decided q4: wait' >"$T/state/herr-nilsson/mail/spec7-owner/new/1.msg"
  echo 'old wait' >"$T/state/merge-train/o_r/waiting-12"
  HERDR_PANE_ID=w1:p7 run_gate 12
  [ "$CODE" = 7 ] || fail "exit $CODE, not unread (7): $OUT"
  [[ $OUT == "unread #12: "*"run the gate again"* ]] || fail "output: $OUT"
  [[ $OUT == *"run the gate again: "*"/mail.sh take spec7-owner" ]] || fail "does not end with the command: $OUT"
  [ "$(XDG_STATE_HOME="$T/state" bash -c "${OUT##*again: }")" = 'from herr-nilsson: decided q4: wait' ] || fail "that command does not print the mail"
  queued && fail "queued #12"
  [ -z "$(inbox)" ] || fail "mailed herr-nilsson: $(inbox)"
  [ ! -e "$T/state/herr-nilsson/mail-ids/issued" ] || fail "recorded a question"
  [ ! -e "$T/state/merge-train/o_r/waiting-12" ] || fail "kept the obsolete wait"
  HERDR_PANE_ID=w1:p7 run_gate 12
  [ "$CODE" = 3 ] || fail "exit $CODE, not decide (3) once read: $OUT"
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

test_a_conflict_joins_the_other_reasons_and_yes_or_an_approval_does_not_pass_it() {
  setup_gate
  verify_round
  pr_is '.mergeable = "CONFLICTING" | .baseRefName = "spec/7-thing"'
  threads false
  run_gate --yes 12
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
    run_gate --yes 12
    not_ready "it is a draft: run forge pr ready 12"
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
  run_gate --yes 12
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

gated() { cat "$T/state/merge-train/o_r/gated-12" 2>/dev/null; }

test_notes_an_outcome_that_needs_no_second_look_at_the_head() {
  setup_gate
  mode none
  run_gate 12
  [ "$(gated)" = 'sha12 decide' ] || fail "decide: $(gated)"
  mode all
  run_gate 12
  [ "$(gated)" = 'sha12 queued' ] || fail "queued: $(gated)"
}

test_notes_nothing_while_the_head_can_still_become_ready() {
  setup_gate
  echo '[{"databaseId":1,"workflowName":"CI","status":"in_progress","conclusion":null,"createdAt":"2026-12-20T10:00:00Z"}]' >"$T/gh/runs.json"
  run_gate 12
  [ -z "$(gated)" ] || fail "running CI: $(gated)"
  ready_pr 12
  run_gate --for sha11 spec7-owner 12
  [ -z "$(gated)" ] && grep -q 'its head is now sha12' <<<"$OUT" || fail "another head: $OUT $(gated)"
  touch "$T/gh/fail-threads"
  run_gate 12
  [ -z "$(gated)" ] || fail "a failed run: $(gated)"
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

test_a_question_that_was_not_sent_or_noted_is_asked_again() {
  setup_gate
  mode none
  mkdir -p "$T/state/merge-train/o_r/gated-12"
  run_gate 12
  [ $CODE = 2 ] && [ -z "$(inbox)" ] || fail "asked without a note: $CODE $OUT"
  rmdir "$T/state/merge-train/o_r/gated-12"
  mv "$T/state/herr-nilsson" "$T/away"; : >"$T/state/herr-nilsson" # no mail can be written
  run_gate 12
  [ $CODE = 2 ] && [ -z "$(gated)" ] || fail "counts as asked: $CODE $OUT $(gated)"
}

test_a_refused_yes_run_and_a_draft_note_nothing() {
  setup_gate
  threads false
  run_gate --yes 12
  [ $CODE = 1 ] && [ -z "$(gated)" ] || fail "--yes: $CODE $(gated)"
  threads true
  jq '.isDraft = true' "$T/gh/view-12.json" >"$T/v" && mv "$T/v" "$T/gh/view-12.json"
  run_gate 12
  [ $CODE = 1 ] && [ -z "$(gated)" ] || fail "draft: $CODE $(gated)"
  auto_merge false; ready_pr 12
  jq '.mergeStateStatus = "UNKNOWN"' "$T/gh/view-12.json" >"$T/v" && mv "$T/v" "$T/gh/view-12.json"
  run_gate 12
  [ $CODE = 1 ] && [ -z "$(gated)" ] || fail "unknown merge state: $CODE $OUT $(gated)"
}

test_for_takes_a_head_and_an_owner_and_no_override() {
  setup_gate
  for args in '--yes --for sha12 spec7-owner 12' '--approved 0123456789ab --for sha12 spec7-owner 12' '--for sha12' '--for'; do
    run_gate $args
    [ $CODE = 2 ] && grep -q '^usage' <<<"$OUT" || fail "$args: $CODE $OUT"
  done
  ! queued 2>/dev/null || fail "queued"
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
