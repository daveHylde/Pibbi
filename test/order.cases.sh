# Cases for test/order.test.ts: the merge-train skill's order.sh says what a PR must wait for.
# Each test_ function runs in its own bash with $T a fresh temp dir and $ORDER the script. The fake gh and the
# PR fixtures are the ready gate's.
. "${CASES%/*}/ready-gate.cases.sh"

# orders LINE…: herr-nilsson's standing orders
orders() { printf '%s\n' "$@" >"$T/agent/herr-nilsson/o_r.orders.md"; }

# files N PATH…: the files PR N touches
files() { local n=$1; shift; printf '%s\n' "$@" >"$T/gh/files-$n.txt"; }

# setup_order: PR 12 and the earlier PR 9, open and green, sharing src/a.ts, in the order `#9 #12`
setup_order() {
  setup_gate
  earlier 9
  files 12 src/a.ts docs/x.md
  orders '- order: #9 #12 the schema first'
}

# earlier N: an open PR N that can land soon, touching src/a.ts
earlier() {
  ready_pr "$1" "feat/$1"
  edit_view "$1" '.state = "OPEN" | .isDraft = false | .mergeable = "MERGEABLE"'
  files "$1" src/a.ts
}

edit_view() { jq "$2" "$T/gh/view-$1.json" >"$T/v" && mv "$T/v" "$T/gh/view-$1.json"; }

run_order() {
  OUT=$(cd "$T" && PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" PI_CODING_AGENT_DIR="$T/agent" bash "$ORDER" "$@" 2>"$T/err")
  CODE=$?
}

says() { run_order 12; [ "$CODE" = 0 ] && [ "$OUT" = "$1" ] || fail "exit $CODE, '$OUT' $(cat "$T/err"), not '$1'"; }

test_waits_for_an_earlier_pr_that_shares_a_file() {
  setup_order
  says 'after #9 (shares src/a.ts)'
}

test_does_not_wait_without_a_shared_file() {
  setup_order
  files 9 src/b.ts
  says ''
}

test_the_later_pr_of_a_line_is_not_waited_for() {
  setup_order
  orders '- order: #12 #9'
  says ''
}

test_no_standing_orders_and_no_order_line_order_nothing() {
  setup_order
  rm "$T/agent/herr-nilsson/o_r.orders.md"
  says ''
  orders '- rule: #9 before #12' '- order: the schema first, then #9 #12'
  says ''
}

test_reads_commas_and_every_order_line() {
  setup_order
  earlier 8
  orders '- order: #9, #12 both on the api' '* order: #8,#12 then the rest'
  says 'after #9 (shares src/a.ts), #8 (shares src/a.ts)'
}

test_a_live_system_orders_without_a_shared_file() {
  setup_order
  files 9 src/b.ts
  orders '- order: #9 #12 live: prod-db the migration first'
  says 'after #9 (live: prod-db)'
}

test_a_renamed_files_old_path_is_shared() {
  setup_order
  printf 'src/new.ts\nsrc/a.ts\n' >"$T/gh/files-9.txt"
  says 'after #9 (shares src/a.ts)'
}

test_passes_an_earlier_pr_that_cannot_land_soon() {
  setup_order
  local edit
  for edit in '.state = "MERGED"' '.state = "CLOSED"' '.isDraft = true' '.mergeable = "CONFLICTING"' \
    '.labels = [{name: "needs-human"}]'; do
    earlier 9
    edit_view 9 "$edit"
    says ''
  done
  earlier 9
  echo '{"labels":[{"name":"needs-human"}]}' >"$T/gh/issue-3.json"
  edit_view 9 '.closingIssuesReferences = [{number: 3, repository: {name: "r", owner: {login: "o"}}}]'
  says ''
}

test_passes_an_earlier_pr_with_a_failed_check_or_an_open_thread() {
  setup_order
  echo '[{"bucket":"pass"},{"bucket":"fail"}]' >"$T/gh/checks-9.json"
  says ''
  echo '[{"bucket":"pending"}]' >"$T/gh/checks-9.json"
  says 'after #9 (shares src/a.ts)'
  threads true false
  says ''
}

test_passes_a_held_earlier_pr() {
  setup_order
  orders '- order: #9 #12 the schema first' '- hold: src/** wait for the audit'
  says ''
  orders '- order: #9 #12 live: prod-db the migration first' '* hold: `src/a.ts` wait for the audit'
  says ''
}

test_waits_for_a_held_earlier_pr_that_is_queued() {
  setup_order
  orders '- order: #9 #12 the schema first' '- hold: src/** wait for the audit'
  edit_view 9 '.autoMergeRequest = {mergeMethod: "SQUASH"}'
  says 'after #9 (shares src/a.ts)'
}

test_a_hold_on_other_files_changes_nothing() {
  setup_order
  orders '- order: #9 #12 the schema first' '- hold: infra/** wait for the audit'
  says 'after #9 (shares src/a.ts)'
}

test_exits_2_when_github_or_the_orders_cannot_be_read() {
  setup_order
  local f
  for f in fail-view fail-files fail-checks; do
    touch "$T/gh/$f"
    run_order 12
    [ "$CODE" = 2 ] && [ -z "$OUT" ] || fail "$f: exit $CODE, '$OUT'"
    rm "$T/gh/$f"
  done
  rm "$T/agent/herr-nilsson/o_r.orders.md"
  mkdir "$T/agent/herr-nilsson/o_r.orders.md"
  run_order 12
  [ "$CODE" = 2 ] && [ -z "$OUT" ] || fail "orders unreadable: exit $CODE, '$OUT'"
}

test_a_pr_with_more_files_than_github_lists_cannot_be_judged() {
  setup_order
  edit_view 9 '.changedFiles = 3001'
  run_order 12
  [ "$CODE" = 2 ] && [ -z "$OUT" ] || fail "exit $CODE, '$OUT'"
}

test_exits_2_on_bad_usage_or_outside_a_repo() {
  setup_order
  local args
  for args in "" "x" "12 13" "--first" "--last 12"; do
    run_order $args
    [ "$CODE" = 2 ] && grep -q usage "$T/err" || fail "'$args': exit $CODE $(cat "$T/err")"
  done
  echo '{"nameWithOwner":""}' >"$T/gh/repo.json"
  run_order 12
  [ "$CODE" = 2 ] && grep -q 'not a GitHub or Gitea repo checkout' "$T/err" || fail "no repo: exit $CODE $(cat "$T/err")"
}

test_exits_2_when_threads_or_issue_labels_cannot_be_read() {
  setup_order
  : >"$T/gh/fail-threads"
  run_order 12
  [ "$CODE" = 2 ] && [ -z "$OUT" ] && grep -q "review threads" "$T/err" || fail "threads: exit $CODE, '$OUT' $(cat "$T/err")"
  rm "$T/gh/fail-threads"
  : >"$T/gh/fail-issue"
  edit_view 9 '.closingIssuesReferences = [{number: 3, repository: {name: "r", owner: {login: "o"}}}]'
  run_order 12
  [ "$CODE" = 2 ] && [ -z "$OUT" ] && grep -q "cannot read issue" "$T/err" || fail "labels: exit $CODE, '$OUT' $(cat "$T/err")"
}

test_first_stops_at_the_first_blocker() {
  setup_order
  earlier 8
  orders '- order: #9 #8 #12'
  says 'after #9 (shares src/a.ts), #8 (shares src/a.ts)'
  : >"$T/gh.log"
  run_order --first 12
  [ "$CODE" = 0 ] && [ "$OUT" = 'after #9 (shares src/a.ts)' ] || fail "exit $CODE, '$OUT'"
  grep -qE 'pr (view|checks) 8' "$T/gh.log" && fail "read #8: $(cat "$T/gh.log")"
  true
}

test_passes_a_needs_human_pr_on_its_view_alone() {
  setup_order
  edit_view 9 '.labels = [{name: "needs-human"}]'
  says ''
  grep -qE 'pr checks 9|files' "$T/gh.log" && fail "read more than the view: $(cat "$T/gh.log")"
  true
}
