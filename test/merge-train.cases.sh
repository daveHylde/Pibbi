# Cases for test/merge-train.test.ts: the merge-train script levels one PR at a time and pulls stuck ones.
# Each test_ function runs in its own bash with $T a fresh temp dir and $TRAIN the script.
export GH_REST="${CASES%/*}/gh-rest.sh"

fail() { echo "FAIL: $*" >&2; exit 1; }

# A fake gh answering from JSON fixtures in $T/gh (prs.json, checks-N.json, view-N.json, runs.json),
# applying -q as gh does, and logging every call to $T/gh.log. run_train keeps what it reports in $T/train.log.
setup_train() {
  mkdir -p "$T/bin" "$T/gh"
  echo '{"nameWithOwner":"o/r"}' >"$T/gh/repo.json"
  echo '[]' >"$T/gh/runs.json"
  cat >"$T/bin/gh" <<'EOF'
#!/bin/bash
. "$GH_REST"
echo "$*" >>"$T/gh.log"
# What the train had done by the time it read the noted PR.
[ "$1 $2 $3" = "pr view 12" ] && { cp "$T/gh.log" "$T/gh-at-note.log"; cp "$T/state/merge-train/o_r/status.json" "$T/status-at-note.json" 2>/dev/null; }
[ "$1 $2" = "pr list" ] && [ -f "$T/gh/fail-list" ] && exit 1
[ "$1 $2" = "run list" ] && [ -f "$T/gh/fail-runs" ] && exit 1
q=. f=""
args=("$@")
for i in "${!args[@]}"; do case ${args[$i]} in -q | --jq) q=${args[$((i + 1))]} ;; esac; done
case "$1 $2" in
  "repo view") f=repo.json ;;
  "pr list") f=prs.json ;;
  "pr checks") f="checks-$3.json" ;;
  "pr view") f="view-$3.json"
    # Without a view of its own, a PR is as the list has it.
    [ -f "$T/gh/$f" ] || { jq -e --argjson n "$3" '.[] | select(.number == $n)' "$T/gh/prs.json" 2>/dev/null | jq -r "$q"; exit; } ;;
  "run list") f=runs.json ;;
  "api graphql") case "$*" in *closingIssuesReferences*) # the lookup of a PR's issues: a null alias is exit 1 with data
      [ -f "$T/gh/issues.json" ] || { echo "gh: HTTP 502" >&2; exit 1; }
      cat "$T/gh/issues.json"; ! grep -q ':null' "$T/gh/issues.json"; exit ;; esac
    f=threads.json ;;
  *) exit 0 ;;
esac
[ -f "$T/gh/$f" ] && jq -rc "$q" "$T/gh/$f"
EOF
  chmod +x "$T/bin/gh"
}

pr() { echo "{\"number\":$1,\"mergeStateStatus\":\"$2\",\"headRefOid\":\"sha$1\",\"autoMergeRequest\":{}}"; }
checks() { local n=$1; shift; printf '%s\n' "$@" | jq -Rn '[inputs | {bucket: .}]' >"$T/gh/checks-$n.json"; }

run_train() {
  OUT=$(PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" PI_CODING_AGENT_DIR="$T/agent" bash "$TRAIN" --once "$@" 2>&1)
  local st=$? told
  told=$(grep -E ' (pulled #|merged #|#[0-9]+ could not be read)' <<<"$OUT") && echo "$told" >>"$T/train.log"
  return $st
}

test_levels_the_oldest_behind_pr_when_nothing_is_in_flight() {
  setup_train
  echo "[$(pr 12 BEHIND), $(pr 9 BEHIND)]" >"$T/gh/prs.json"
  checks 12 pass; checks 9 pass
  run_train
  grep -qx 'pr update-branch 9' "$T/gh.log" || fail "did not level #9: $(cat "$T/gh.log")"
  grep -q 'update-branch 12' "$T/gh.log" && fail "levelled #12 too"
  true
}

test_waits_while_a_queued_pr_has_ci_running() {
  setup_train
  echo "[$(pr 9 BLOCKED), $(pr 12 BEHIND)]" >"$T/gh/prs.json"
  checks 9 pass pending; checks 12 pass
  run_train
  grep -q 'update-branch' "$T/gh.log" && fail "levelled a PR while #9 ran CI"
  true
}

test_a_failed_pr_is_rerun_once_then_pulled_and_the_train_moves_on() {
  setup_train
  echo "[$(pr 9 BLOCKED), $(pr 12 BEHIND)]" >"$T/gh/prs.json"
  checks 9 pass fail; checks 12 pass
  echo '[{"databaseId":77,"conclusion":"failure"},{"databaseId":78,"conclusion":"success"}]' >"$T/gh/runs.json"
  run_train
  grep -qx 'run rerun 77 --failed' "$T/gh.log" || fail "did not rerun the failed run: $(cat "$T/gh.log")"
  grep -q 'update-branch' "$T/gh.log" && fail "levelled #12 during the rerun"
  : >"$T/gh.log"
  run_train
  grep -qx 'pr merge 9 --disable-auto' "$T/gh.log" || fail "did not pull #9 after the second failure"
  grep -qx 'pr update-branch 12' "$T/gh.log" || fail "train did not move on to #12"
  grep -q '.*pulled #9' "$T/train.log" || fail "not reported: $(cat "$T/train.log")"
}

test_a_queued_draft_is_pulled() {
  setup_train
  echo "[$(pr 9 CLEAN | jq -c '.isDraft = true')]" >"$T/gh/prs.json"
  checks 9 pass
  run_train
  grep -qx 'pr merge 9 --disable-auto' "$T/gh.log" || fail "did not pull the draft #9"
  grep -q 'pulled #9 from the train: it is a draft' "$T/train.log" || fail "not reported: $(cat "$T/train.log")"
}

test_a_conflicting_pr_is_pulled() {
  setup_train
  echo "[$(pr 9 DIRTY)]" >"$T/gh/prs.json"
  run_train
  grep -qx 'pr merge 9 --disable-auto' "$T/gh.log" || fail "did not pull DIRTY #9"
  grep -q 'conflicts with main' "$T/train.log" || fail "conflict not reported"
}

test_a_green_but_blocked_pr_is_pulled_after_three_rounds() {
  setup_train
  echo "[$(pr 9 BLOCKED)]" >"$T/gh/prs.json"
  checks 9 pass
  run_train; run_train
  grep -q 'disable-auto' "$T/gh.log" && fail "pulled before the third round"
  run_train
  grep -qx 'pr merge 9 --disable-auto' "$T/gh.log" || fail "did not pull #9 on the third round"
}

test_reports_a_merge() {
  setup_train
  echo "[$(pr 9 CLEAN)]" >"$T/gh/prs.json"
  checks 9 pass
  run_train
  echo '[]' >"$T/gh/prs.json"
  echo '{"state":"MERGED"}' >"$T/gh/view-9.json"
  run_train
  grep -q '.*merged #9' "$T/train.log" || fail "merge not reported: $(cat "$T/train.log")"
}

test_a_pr_both_seen_queued_and_marked_by_the_gate_is_reported_once() {
  setup_train
  echo "[$(pr 9 CLEAN)]" >"$T/gh/prs.json"
  checks 9 pass
  run_train
  touch "$T/state/merge-train/o_r/queued-9"
  echo '[]' >"$T/gh/prs.json"
  echo '{"state":"MERGED"}' >"$T/gh/view-9.json"
  run_train
  [ "$(grep -c 'merged #9' "$T/train.log")" = 1 ] || fail "not reported once: $(cat "$T/train.log")"
}

test_an_open_pr_stays_tracked_when_gh_cannot_list_the_queue() {
  setup_train
  mkdir -p "$T/state/merge-train/o_r"
  touch "$T/state/merge-train/o_r/queued-9" "$T/gh/fail-list"
  echo '{"state":"OPEN"}' >"$T/gh/view-9.json"
  run_train
  rm "$T/gh/fail-list"
  echo '[]' >"$T/gh/prs.json"
  echo '{"state":"MERGED"}' >"$T/gh/view-9.json"
  run_train
  grep -q 'merged #9' "$T/train.log" || fail "merge not reported after the list failed once"
}

test_a_merge_gh_could_not_confirm_is_reported_the_next_round() {
  setup_train
  echo '[]' >"$T/gh/prs.json"
  mkdir -p "$T/state/merge-train/o_r"
  touch "$T/state/merge-train/o_r/queued-9"
  run_train
  echo '{"state":"MERGED"}' >"$T/gh/view-9.json"
  run_train
  grep -q 'merged #9' "$T/train.log" || fail "merge not reported after gh failed once"
}

test_a_behind_pr_with_old_failures_is_levelled_not_pulled() {
  setup_train
  echo "[$(pr 9 BEHIND)]" >"$T/gh/prs.json"
  checks 9 fail
  run_train
  grep -qx 'pr update-branch 9' "$T/gh.log" || fail "did not level #9"
  grep -qE 'disable-auto|rerun' "$T/gh.log" && fail "judged a stale run"
  true
}

test_a_needs_human_pr_is_held_off_the_train_until_a_human_verifies_it() {
  setup_train
  echo "[$(pr 9 CLEAN | jq -c '.labels = [{"name":"ui"},{"name":"needs-human"}]'), $(pr 12 BEHIND | jq -c '.labels = [{"name":"ui"}]')]" >"$T/gh/prs.json"
  checks 9 pass; checks 12 pass
  run_train
  grep -qx 'pr merge 9 --disable-auto' "$T/gh.log" || fail "did not pull needs-human #9: $(cat "$T/gh.log")"
  grep -q 'pulled #9 from the train: it is labelled needs-human: a human verifies it first. Auto-merge is off; queue it again once approved.' "$T/train.log" || fail "hold not reported: $(cat "$T/train.log")"
  grep -qx 'pr update-branch 12' "$T/gh.log" || fail "train did not move on to #12"
  grep -q 'checks 9' "$T/gh.log" && fail "judged #9's checks"
  true
}

status() { jq -c "$1" "$T/state/merge-train/o_r/status.json"; }

test_writes_status_json_in_landing_order() {
  setup_train
  echo "[$(pr 12 BEHIND), $(pr 11 CLEAN), $(pr 9 BLOCKED)]" >"$T/gh/prs.json"
  checks 9 pass pending; checks 11 pass
  run_train
  got=$(status '[.queue[] | [.pr, .merge_state, .ci]]')
  [ "$got" = '[[9,"BLOCKED","running"],[11,"CLEAN","passing"],[12,"BEHIND",""]]' ] ||
    fail "queue: $got"
  got=$(status '[.version, .repo, .next, .running]')
  [ "$got" = '[1,"o/r",9,false]' ] || fail "header: $got"
}

test_status_json_records_pulls_and_merges() {
  setup_train
  echo "[$(pr 9 DIRTY), $(pr 12 CLEAN)]" >"$T/gh/prs.json"
  checks 12 pass
  run_train
  got=$(status '[.queue[].pr, .last_pulled.pr, .last_pulled.reason]')
  [ "$got" = '[12,9,"it conflicts with main"]' ] || fail "after pull: $got"
  echo '[]' >"$T/gh/prs.json"
  echo '{"state":"MERGED"}' >"$T/gh/view-12.json"
  run_train
  got=$(status '[.queue, .next, .last_merged.pr, .last_pulled.pr]')
  [ "$got" = '[[],0,12,9]' ] || fail "after merge: $got"
}

test_status_json_keeps_the_last_queue_when_the_list_fails() {
  setup_train
  echo "[$(pr 11 CLEAN)]" >"$T/gh/prs.json"
  checks 11 pass
  run_train
  touch "$T/gh/fail-list"
  run_train
  got=$(status '[.queue[].pr, .next, .running]')
  [ "$got" = '[11,11,false]' ] || fail "queue after a failed list: $got"
}

CI_GREEN="$(dirname "$TRAIN")/ci-green.sh"

# ci-green.sh <pr>: exit 0 only when the PR's head commit has completed runs, the latest of each workflow a success.
run_ci_green() {
  echo '{"headRefOid":"sha7"}' >"$T/gh/view-7.json"
  echo "$1" >"$T/gh/runs.json"
  OUT=$(PATH="$T/bin:$PATH" bash "$CI_GREEN" 7 2>&1); RC=$?
}

test_ci_green_passes_when_the_latest_run_of_every_workflow_succeeded() {
  setup_train
  run_ci_green '[{"databaseId":3,"workflowName":"ci","status":"completed","conclusion":"success","createdAt":"2026-12-20T10:00:00Z"},{"databaseId":2,"workflowName":"ci","status":"completed","conclusion":"failure","createdAt":"2026-12-20T09:00:00Z"}]'
  [ "$RC" = 0 ] || fail "blocked a green head: $OUT"
  grep -qx 'run list --commit sha7 --json databaseId,workflowName,status,conclusion,createdAt' "$T/gh.log" || fail "did not ask for the head commit's runs: $(cat "$T/gh.log")"
}

# A workflow_run review attaches to main's SHA; on the head it is only a skipped review_requested run.
test_ci_green_passes_a_skipped_or_neutral_review_run_beside_a_green_ci() {
  setup_train
  run_ci_green '[{"databaseId":3,"workflowName":"ci","status":"completed","conclusion":"success","createdAt":"2026-12-20T10:00:00Z"},{"databaseId":4,"workflowName":"Pi PR review","status":"completed","conclusion":"skipped","createdAt":"2026-12-20T11:00:00Z"},{"databaseId":5,"workflowName":"Lint","status":"completed","conclusion":"neutral","createdAt":"2026-12-20T11:00:00Z"}]'
  [ "$RC" = 0 ] || fail "blocked on a skipped/neutral run: $OUT"
}

test_ci_green_blocks_a_head_whose_runs_were_all_skipped() {
  setup_train
  run_ci_green '[{"databaseId":4,"workflowName":"Pi PR review","status":"completed","conclusion":"skipped","createdAt":"2026-12-20T11:00:00Z"}]'
  [ "$RC" != 0 ] || fail "passed a head with only skipped runs"
  grep -q 'no CI run' <<<"$OUT" || fail "no reason given: $OUT"
}

test_ci_green_blocks_a_head_with_no_runs() {
  setup_train
  run_ci_green '[]'
  [ "$RC" != 0 ] || fail "passed a head with no runs"
  grep -q 'no CI run' <<<"$OUT" || fail "no reason given: $OUT"
}

test_ci_green_blocks_a_run_still_going() {
  setup_train
  run_ci_green '[{"databaseId":3,"workflowName":"ci","status":"in_progress","conclusion":null,"createdAt":"2026-12-20T10:00:00Z"}]'
  [ "$RC" != 0 ] || fail "passed a running head"
  grep -q 'run rerun' "$T/gh.log" && fail "reran a run that is still going"
  true
}

test_ci_green_blocks_a_cancelled_run_and_reruns_it() {
  setup_train
  run_ci_green '[{"databaseId":3,"workflowName":"ci","status":"completed","conclusion":"cancelled","createdAt":"2026-12-20T10:00:00Z"}]'
  [ "$RC" != 0 ] || fail "passed a cancelled head"
  grep -qx 'run rerun 3' "$T/gh.log" || fail "did not rerun the cancelled run: $(cat "$T/gh.log")"
}

test_ci_green_blocks_a_failed_run_without_rerunning_it() {
  setup_train
  run_ci_green '[{"databaseId":3,"workflowName":"ci","status":"completed","conclusion":"failure","createdAt":"2026-12-20T10:00:00Z"}]'
  [ "$RC" != 0 ] || fail "passed a failed head"
  grep -q 'run rerun' "$T/gh.log" && fail "reran a failed run"
  true
}

test_ci_green_exits_2_on_bad_usage_unreadable_head_or_failed_run_list() {
  setup_train
  PATH="$T/bin:$PATH" bash "$CI_GREEN" >/dev/null 2>&1; [ $? = 2 ] || fail "no argument did not exit 2"
  PATH="$T/bin:$PATH" bash "$CI_GREEN" 7 >/dev/null 2>&1; [ $? = 2 ] || fail "an unreadable head did not exit 2"
  echo '{"headRefOid":"sha7"}' >"$T/gh/view-7.json"; touch "$T/gh/fail-runs"
  PATH="$T/bin:$PATH" bash "$CI_GREEN" 7 >/dev/null 2>&1; [ $? = 2 ] || fail "a failed run list did not exit 2"
}

test_a_pr_whose_checks_cannot_be_read_is_neither_pulled_nor_passed() {
  setup_train
  echo "[$(pr 9 BLOCKED), $(pr 12 BEHIND)]" >"$T/gh/prs.json"
  sed -i '2a [ "$1 $2" = "pr checks" ] \&\& { echo "gh: API rate limit exceeded (HTTP 403)" >\&2; exit 1; }' "$T/bin/gh"
  for _ in 1 2 3 4; do run_train; done
  grep -qE 'disable-auto|update-branch' "$T/gh.log" && fail "acted without knowing: $(cat "$T/gh.log")"
  grep -q '#9: cannot read its checks: .*rate limit' <<<"$OUT" || fail "not logged: $OUT"
}

test_a_pr_whose_view_fails_is_left_for_the_next_round() {
  setup_train
  echo "[$(pr 9 CLEAN), $(pr 12 BEHIND)]" >"$T/gh/prs.json"
  checks 9 fail
  sed -i '2a [ "$1 $2 $3" = "pr view 9" ] \&\& { echo "gh: HTTP 502" >\&2; exit 1; }' "$T/bin/gh"
  run_train
  grep -qE 'disable-auto|update-branch|run rerun|pr checks 9' "$T/gh.log" && fail "judged it without knowing: $(cat "$T/gh.log")"
  grep -q '#9: cannot read its merge state: .*HTTP 502' <<<"$OUT" || fail "not logged: $OUT"
}

test_a_queued_pr_that_cannot_be_read_is_reported_once_after_five_rounds() {
  setup_train
  echo "[$(pr 9 CLEAN), $(pr 12 BEHIND)]" >"$T/gh/prs.json"
  sed -i '2a [ "$1 $2 $3" = "pr view 9" ] \&\& { echo "gh: HTTP 502" >\&2; exit 1; }' "$T/bin/gh"
  for _ in 1 2 3 4; do run_train; done
  [ ! -e "$T/train.log" ] || fail "told early: $(cat "$T/train.log")"
  for _ in 5 6 7; do run_train; done
  [ "$(grep -c '#9 could not be read for 5 rounds.*HTTP 502' "$T/train.log")" = 1 ] || fail "not told once: $(cat "$T/train.log")"
}

test_ci_green_refuses_a_look_at_no_head() {
  setup_train
  PATH="$T/bin:$PATH" bash "$(dirname "$TRAIN")/ci-green.sh" --look "" 7 >/dev/null 2>"$T/err"
  [ $? = 2 ] && grep -q '^usage' "$T/err" || fail "took an empty head: $(cat "$T/err")"
}

# A Gitea repo as the train tells one: `forge repo key` puts a host before the name. The rest is the fake gh's.
setup_gitea_train() {
  setup_train
  local skill=$(dirname "$TRAIN") real
  real=$(cd "$skill/../../../scripts/bin" && pwd)/forge
  mkdir -p "$T/copy/skills/pibbi" "$T/copy/scripts/bin"
  cp -r "$skill" "$T/copy/skills/pibbi/"
  printf '#!/bin/bash\n[ "$1 $2" != "repo key" ] || { echo git.example_o_r; exit; }\nexec "%s" "$@"\n' "$real" >"$T/copy/scripts/bin/forge"
  chmod +x "$T/copy/scripts/bin/forge"
  TRAIN=$T/copy/skills/pibbi/merge-train/merge-train.sh
}
taken_off() { grep -qx 'pr merge 9 --disable-auto' "$T/gh.log"; }

test_on_gitea_a_conflict_is_pulled_only_once_two_rounds_say_so() {
  setup_gitea_train
  echo "[$(pr 9 DIRTY)]" >"$T/gh/prs.json"
  run_train
  taken_off && fail "pulled at the first DIRTY"
  run_train
  taken_off || fail "not pulled at the second DIRTY: $OUT"
}

test_on_gitea_another_state_or_head_starts_the_conflict_count_again() {
  setup_gitea_train
  checks 9 pass
  echo "[$(pr 9 DIRTY)]" >"$T/gh/prs.json"; run_train
  echo "[$(pr 9 CLEAN)]" >"$T/gh/prs.json"; run_train
  echo "[$(pr 9 DIRTY)]" >"$T/gh/prs.json"; run_train
  taken_off && fail "pulled though the DIRTY rounds were not in a row"
  echo "[$(pr 9 DIRTY | jq -c '.headRefOid = "new"')]" >"$T/gh/prs.json"; run_train
  taken_off && fail "pulled for another head's DIRTY"
  true
}

test_a_held_pr_is_pulled_off_the_train() {
  setup_train
  echo "[$(pr 9 CLEAN | jq -c '.labels = [{"name":"On-Hold"}]'), $(pr 12 CLEAN | jq -c '.labels = [{"name":"merge-later"}]')]" >"$T/gh/prs.json"
  checks 9 pass; checks 12 pass
  run_train
  grep -qx 'pr merge 9 --disable-auto' "$T/gh.log" || fail "did not pull on-hold #9: $(cat "$T/gh.log")"
  grep -qx 'pr merge 12 --disable-auto' "$T/gh.log" || fail "did not pull merge-later #12: $(cat "$T/gh.log")"
  grep -q 'pulled #9 from the train: it is labelled on-hold' "$T/train.log" || fail "hold not reported: $(cat "$T/train.log")"
  grep -q 'pulled #12 from the train: it is labelled merge-later' "$T/train.log" || fail "hold not reported: $(cat "$T/train.log")"
}

# merge-check.sh holds a shared lock for an instant: a train that starts just then waits for it.
test_a_train_starting_during_a_merge_checks_probe_still_starts() {
  setup_train
  echo '[]' >"$T/gh/prs.json"
  local lock="$T/state/merge-train/o_r/lock"
  mkdir -p "${lock%/*}"
  (flock -sn 8 && : >"$T/probing" && /bin/sleep 0.5) 8>"$lock" &
  for _ in $(seq 100); do [ -e "$T/probing" ] && break; /bin/sleep 0.02; done
  run_train || fail "the train did not start: $OUT"
  wait
}
