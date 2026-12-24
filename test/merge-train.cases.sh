# Cases for test/merge-train.test.ts: the merge-train script levels one PR at a time and pulls stuck ones.
# Each test_ function runs in its own bash with $T a fresh temp dir and $TRAIN the script.
export GH_REST="${CASES%/*}/gh-rest.sh"

fail() { echo "FAIL: $*" >&2; exit 1; }

# A fake gh answering from JSON fixtures in $T/gh (prs.json, checks-N.json, view-N.json, runs.json),
# applying -q as gh does, and logging every call to $T/gh.log. A fake herdr logs to $T/herdr.log.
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
  # mail.sh only looks up where an agent and a mailbox's pane are: not logged, so herdr.log holds what was told.
  printf '#!/bin/bash\ncase "$1 $2" in "agent list"|"machine list"|"pane get") exit 0 ;; esac\necho "$*" >>"$T/herdr.log"\n' >"$T/bin/herdr"
  chmod +x "$T/bin/gh" "$T/bin/herdr"
}

pr() { echo "{\"number\":$1,\"mergeStateStatus\":\"$2\",\"headRefOid\":\"sha$1\",\"autoMergeRequest\":{}}"; }
checks() { local n=$1; shift; printf '%s\n' "$@" | jq -Rn '[inputs | {bucket: .}]' >"$T/gh/checks-$n.json"; }

run_train() {
  OUT=$(PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" PI_CODING_AGENT_DIR="$T/agent" bash "$TRAIN" --once --notify overseer "$@" 2>&1)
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
  grep -q 'agent prompt overseer .*pulled #9' "$T/herdr.log" || fail "overseer not told: $(cat "$T/herdr.log")"
}

test_a_conflicting_pr_is_pulled() {
  setup_train
  echo "[$(pr 9 DIRTY)]" >"$T/gh/prs.json"
  run_train
  grep -qx 'pr merge 9 --disable-auto' "$T/gh.log" || fail "did not pull DIRTY #9"
  grep -q 'conflicts with main' "$T/herdr.log" || fail "conflict not reported"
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
  grep -q 'agent prompt overseer .*merged #9' "$T/herdr.log" || fail "merge not reported: $(cat "$T/herdr.log")"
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
  [ "$(grep -c 'merged #9' "$T/herdr.log")" = 1 ] || fail "not reported once: $(cat "$T/herdr.log")"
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
  grep -q 'merged #9' "$T/herdr.log" || fail "merge not reported after the list failed once"
}

test_a_merge_gh_could_not_confirm_is_reported_the_next_round() {
  setup_train
  echo '[]' >"$T/gh/prs.json"
  mkdir -p "$T/state/merge-train/o_r"
  touch "$T/state/merge-train/o_r/queued-9"
  run_train
  echo '{"state":"MERGED"}' >"$T/gh/view-9.json"
  run_train
  grep -q 'merged #9' "$T/herdr.log" || fail "merge not reported after gh failed once"
}

test_keeps_a_report_the_busy_overseer_refused_for_the_next_round() {
  setup_train
  printf '#!/bin/bash\nexit 1\n' >"$T/bin/herdr"
  echo "[$(pr 9 DIRTY)]" >"$T/gh/prs.json"
  run_train
  grep -q 'pulled #9' "$T/state/merge-train/o_r/outbox" || fail "refused report was dropped"
}

gone_inbox() { # gone_inbox NAME: NAME's claimed inbox is left from a pane that is gone, its agent live nowhere
  setup_train
  echo '[]' >"$T/gh/prs.json"
  mkdir -p "$T/state/herr-nilsson/mail/$1/"{tmp,new,cur} "$T/state/merge-train/o_r"
  echo wE:pDW >"$T/state/herr-nilsson/mail/$1/pane"
  cat >"$T/bin/herdr" <<'EOF'
#!/bin/bash
case "$1 $2" in
  "agent list") echo '{"result":{"agents":[]}}'; exit ;;
  "machine list") exit 0 ;;
  "pane get") echo '{"error":{"code":"pane_not_found","message":"pane wE:pDW not found"}}' >&2; exit 1 ;;
esac
echo "$*" >>"$T/herdr.log"
EOF
  printf '%s\t%s\n' "$1" 'from merge-train (o/r): merged #9' >"$T/state/merge-train/o_r/outbox"
}

test_a_report_for_a_session_that_is_gone_goes_to_herr_nilsson() {
  gone_inbox spec7-owner
  run_train
  run_train
  grep -q 'agent prompt herr-nilsson-r from merge-train (o/r): merged #9 .*spec7-owner' "$T/herdr.log" || fail "herr-nilsson not told: $OUT $(cat "$T/herdr.log" "$T/state/merge-train/o_r/outbox")"
  [ -s "$T/state/merge-train/o_r/outbox" ] && fail "the report is still queued: $(cat "$T/state/merge-train/o_r/outbox")"
  true
}

test_a_report_for_a_herr_nilsson_who_is_gone_stays_queued() {
  gone_inbox herr-nilsson-r
  local queued
  queued=$(cat "$T/state/merge-train/o_r/outbox")
  run_train
  run_train
  [ "$(cat "$T/state/merge-train/o_r/outbox")" = "$queued" ] || fail "not queued as it was: $(cat "$T/state/merge-train/o_r/outbox")"
}

test_a_report_lands_in_the_inbox_herr_nilsson_claimed_not_its_input_field() {
  setup_train
  mkdir -p "$T/state/herr-nilsson/mail/overseer/"{tmp,new,cur}
  echo w1:p1 >"$T/state/herr-nilsson/mail/overseer/pane"
  echo "[$(pr 9 DIRTY)]" >"$T/gh/prs.json"
  run_train
  [ -e "$T/herdr.log" ] && fail "typed into the pane: $(cat "$T/herdr.log")"
  grep -q 'from merge-train (o/r): .*pulled #9' "$T/state/herr-nilsson/mail/overseer/new/"*.msg || fail "no report in the inbox"
  [ -s "$T/state/merge-train/o_r/outbox" ] && fail "delivered report kept in the outbox"
  true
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
  grep -q 'pulled #9 from the train: it is labelled needs-human: a human verifies it first. Auto-merge is off; queue it again once approved.' "$T/herdr.log" || fail "hold not reported: $(cat "$T/herdr.log")"
  grep -qx 'pr update-branch 12' "$T/gh.log" || fail "train did not move on to #12"
  grep -q 'checks 9' "$T/gh.log" && fail "judged #9's checks"
  true
}

# Reports go to the PR's owner: the sessions file (kids, then owners), then the decisions file's adopted, else
# --notify, else herr-nilsson-<repo>.
board() { mkdir -p "$T/agent/herr-nilsson"; echo "$2" >"$T/agent/herr-nilsson/o_r.$1.json"; }

test_reports_go_to_the_pr_owner_on_the_board_else_the_notify_target() {
  setup_train
  board sessions '{"version":1,"kids":[{"name":"spec7-owner","pr":9,"inbox":"spec7-box"},{"name":"spec8-owner","pr":16,"inbox":"spec8-box"},{"name":"grill-x"}],"owners":{"12":"kid-b","15":"herr-nilsson"}}'
  board decisions '{"version":1,"adopted":[{"name":"kid-a","pr":13}]}'
  mkdir -p "$T/state/herr-nilsson/mail/spec8-box/"{tmp,new,cur} # spec8-owner claimed its inbox; spec7-owner did not
  echo w1:p8 >"$T/state/herr-nilsson/mail/spec8-box/pane"
  echo "[$(pr 9 DIRTY), $(pr 12 DIRTY), $(pr 13 DIRTY), $(pr 14 DIRTY), $(pr 15 DIRTY), $(pr 16 DIRTY)]" >"$T/gh/prs.json"
  mkdir -p "$T/state/merge-train/o_r"
  echo 'from merge-train (o/r): an older line' >"$T/state/merge-train/o_r/outbox" # queued without a receiver
  run_train
  grep -q 'agent prompt spec7-owner .*pulled #9' "$T/herdr.log" || fail "#9 (inbox unclaimed) not prompted to its agent: $(cat "$T/herdr.log")"
  grep -q 'pulled #16' "$T/state/herr-nilsson/mail/spec8-box/new/"*.msg || fail "#16 not in its session's claimed inbox"
  grep -q 'pulled #16' "$T/herdr.log" && fail "#16 typed into a pane: $(cat "$T/herdr.log")"
  grep -q 'agent prompt kid-b .*pulled #12' "$T/herdr.log" || fail "#12 not to its owner: $(cat "$T/herdr.log")"
  grep -q 'agent prompt kid-a .*pulled #13' "$T/herdr.log" || fail "#13 not to its adopted session: $(cat "$T/herdr.log")"
  grep -q 'agent prompt overseer .*pulled #14' "$T/herdr.log" || fail "unowned #14 not to --notify: $(cat "$T/herdr.log")"
  grep -q 'agent prompt herr-nilsson-r .*pulled #15' "$T/herdr.log" || fail "#15 owned by herr-nilsson not to herr-nilsson-r"
  grep -q 'agent prompt overseer from merge-train (o/r): an older line' "$T/herdr.log" || fail "older outbox line not sent"
  [ "$(grep -c 'agent prompt' "$T/herdr.log")" = 6 ] || fail "a report went twice: $(cat "$T/herdr.log")"
}

test_a_merge_lands_in_the_owner_inbox_and_an_unowned_one_goes_to_herr_nilsson() {
  setup_train
  board sessions '{"version":1,"kids":[{"name":"spec7-owner","pr":9}]}'
  mkdir -p "$T/state/herr-nilsson/mail/spec7-owner/"{tmp,new,cur}
  echo w1:p1 >"$T/state/herr-nilsson/mail/spec7-owner/pane"
  echo "[$(pr 9 CLEAN), $(pr 12 CLEAN)]" >"$T/gh/prs.json"
  checks 9 pass; checks 12 pass
  run_bare() { PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" PI_CODING_AGENT_DIR="$T/agent" bash "$TRAIN" --once >/dev/null 2>&1; }
  run_bare
  echo '[]' >"$T/gh/prs.json"
  echo '{"state":"MERGED"}' >"$T/gh/view-9.json"; echo '{"state":"MERGED"}' >"$T/gh/view-12.json"
  run_bare
  grep -q 'from merge-train (o/r): merged #9' "$T/state/herr-nilsson/mail/spec7-owner/new/"*.msg || fail "owner's merge not in its inbox"
  grep -q 'merged #9' "$T/herdr.log" && fail "owner's merge typed into a pane: $(cat "$T/herdr.log")"
  grep -q 'agent prompt herr-nilsson-r .*merged #12' "$T/herdr.log" || fail "unowned merge not to herr-nilsson: $(cat "$T/herdr.log")"
  [ -s "$T/state/merge-train/o_r/outbox" ] && fail "delivered reports kept in the outbox"
  true
}

# The stall of 2026-12-21: spec3155-owner and spec3183-owner, live but in no owners entry and with no pr on their kid,
# never got merged #N.
test_a_merge_finds_its_owner_by_owners_then_kid_branch_then_the_spec_session_inbox() {
  setup_train
  board sessions '{"version":1,"kids":[{"name":"spec5-owner","branch":"spec/5-x"},{"name":"spec6-owner","pr":12},{"name":"spec7-owner","pr":14,"inbox":"spec7-box"}],"owners":{"12":"kid-b","14":"herr-nilsson","15":"spec7-owner"}}'
  for box in spec31-owner spec5-owner kid-b spec7-box; do
    mkdir -p "$T/state/herr-nilsson/mail/$box/"{tmp,new,cur}; echo w1:p1 >"$T/state/herr-nilsson/mail/$box/pane"
  done
  echo "[$(pr 9 CLEAN), $(pr 11 CLEAN), $(pr 12 CLEAN), $(pr 13 CLEAN), $(pr 14 CLEAN), $(pr 15 CLEAN)]" >"$T/gh/prs.json"
  checks 9 pass; checks 11 pass; checks 12 pass; checks 13 pass; checks 14 pass; checks 15 pass
  run_bare() { PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" PI_CODING_AGENT_DIR="$T/agent" bash "$TRAIN" --once >/dev/null 2>&1; }
  run_bare
  echo '[]' >"$T/gh/prs.json"
  echo '{"state":"MERGED","headRefName":"spec/31-thing"}' >"$T/gh/view-9.json"
  echo '{"state":"MERGED","headRefName":"spec/5-x"}' >"$T/gh/view-11.json"
  echo '{"state":"MERGED","headRefName":"spec/6-y"}' >"$T/gh/view-12.json"
  echo '{"state":"MERGED","headRefName":"spec/32-none"}' >"$T/gh/view-13.json"
  echo '{"state":"MERGED","headRefName":"spec/7-a"}' >"$T/gh/view-14.json"; echo '{"state":"MERGED","headRefName":"fix/b"}' >"$T/gh/view-15.json"
  run_bare
  [ "$(grep -l 'merged #1[45]' "$T/state/herr-nilsson/mail/spec7-box/new/"*.msg | wc -l)" = 2 ] ||
    fail "#14 (owners: herr-nilsson, kid holds it) and #15 (owners: spec7-owner) not both in spec7-owner's inbox: $(cat "$T/herdr.log")"
  grep -q 'merged #9' "$T/state/herr-nilsson/mail/spec31-owner/new/"*.msg || fail "#9 not to spec31-owner, the spec branch's session"
  grep -q 'merged #11' "$T/state/herr-nilsson/mail/spec5-owner/new/"*.msg || fail "#11 not to the kid on its branch"
  grep -q 'merged #12' "$T/state/herr-nilsson/mail/kid-b/new/"*.msg || fail "#12 not to its owners entry first"
  grep -q 'agent prompt herr-nilsson-r .*merged #13' "$T/herdr.log" || fail "#13 (spec32-owner has no inbox) not to herr-nilsson: $(cat "$T/herdr.log")"
  grep -q 'spec32-owner\|spec6-owner' "$T/herdr.log" && fail "mailed a session with no claim: $(cat "$T/herdr.log")"
  true
}

test_a_pulled_pr_on_a_spec_branch_goes_to_its_spec_session() {
  setup_train
  mkdir -p "$T/state/herr-nilsson/mail/spec31-owner/"{tmp,new,cur}; echo w1:p1 >"$T/state/herr-nilsson/mail/spec31-owner/pane"
  echo "[$(pr 9 DIRTY | jq -c '.headRefName = "spec/31-thing"')]" >"$T/gh/prs.json"
  run_train
  grep -q 'pulled #9' "$T/state/herr-nilsson/mail/spec31-owner/new/"*.msg || fail "pull not to spec31-owner: $(cat "$T/herdr.log" 2>/dev/null)"
  grep -q closingIssuesReferences "$T/gh.log" && fail "asked GitHub though the branch's number settled it"
  true
}

# #494: a spec session's PR for one ticket. #492 and #494 are on the ticket's branch, not the spec's.
ticket_prs() {
  setup_train
  mkdir -p "$T/state/herr-nilsson/mail/spec484-owner/"{tmp,new,cur}; echo w1:p1 >"$T/state/herr-nilsson/mail/spec484-owner/pane"
  echo "[$(pr 492 CLEAN), $(pr 494 DIRTY | jq -c '.headRefName = "spec/427-other"')]" >"$T/gh/prs.json"
  checks 492 pass
  echo '{"state":"MERGED","headRefName":"spec/427-reload-crash"}' >"$T/gh/view-492.json"
}
merge_the_ticket_pr() { run_train; echo '[]' >"$T/gh/prs.json"; run_train; }
told_spec484() {
  for what in 'merged #492' 'pulled #494'; do
    grep -q "$what" "$T/state/herr-nilsson/mail/spec484-owner/new/"*.msg || fail "$what not to spec484-owner: $(cat "$T/herdr.log" 2>/dev/null)"
  done
  [ -e "$T/herdr.log" ] && fail "also told another: $(cat "$T/herdr.log")"
  true
}

test_a_ticket_pr_reports_to_the_session_of_its_owners_entry() {
  ticket_prs
  board sessions '{"version":1,"kids":[{"name":"spec484-owner","issue":484}],"owners":{"492":"spec484-owner","494":"spec484-owner"}}'
  merge_the_ticket_pr
  told_spec484
  grep -q closingIssuesReferences "$T/gh.log" && fail "asked GitHub though the board named the owner"
  true
}

test_a_ticket_pr_on_no_board_reports_to_the_spec_session_of_its_issues_parent() {
  ticket_prs
  echo '{"data":{"repository":{"nameWithOwner":"o/r","p492":{"closingIssuesReferences":{"nodes":[]}},"p494":{"closingIssuesReferences":{"nodes":[]}},"i427":{"number":427,"repository":{"nameWithOwner":"o/r"},"parent":{"number":484,"repository":{"nameWithOwner":"o/r"}}}}}}' >"$T/gh/issues.json"
  merge_the_ticket_pr
  told_spec484
}

test_a_pr_on_no_numbered_branch_reports_to_the_session_of_the_issue_it_closes() {
  ticket_prs
  echo '[]' >"$T/gh/prs.json"
  echo '{"state":"MERGED","headRefName":"fix/reload"}' >"$T/gh/view-492.json"
  echo '{"data":{"repository":{"nameWithOwner":"o/r","p492":{"closingIssuesReferences":{"nodes":[{"number":427,"repository":{"nameWithOwner":"o/r"},"parent":{"number":484,"repository":{"nameWithOwner":"o/r"}}}]}}}}}' >"$T/gh/issues.json"
  mkdir -p "$T/state/merge-train/o_r"; touch "$T/state/merge-train/o_r/queued-492"
  run_train
  grep -q 'merged #492' "$T/state/herr-nilsson/mail/spec484-owner/new/"*.msg || fail "not to spec484-owner: $(cat "$T/herdr.log" 2>/dev/null)"
}

test_another_repos_issue_of_the_same_number_does_not_report_to_the_session() {
  ticket_prs
  echo '[]' >"$T/gh/prs.json"
  echo '{"state":"MERGED","headRefName":"fix/reload"}' >"$T/gh/view-492.json"
  echo '{"data":{"repository":{"nameWithOwner":"o/r","p492":{"closingIssuesReferences":{"nodes":[{"number":484,"repository":{"nameWithOwner":"o/other"},"parent":null},{"number":427,"repository":{"nameWithOwner":"o/r"},"parent":{"number":484,"repository":{"nameWithOwner":"o/other"}}}]}}}}}' >"$T/gh/issues.json"
  mkdir -p "$T/state/merge-train/o_r"; touch "$T/state/merge-train/o_r/queued-492"
  run_train
  grep -q 'agent prompt overseer .*merged #492' "$T/herdr.log" || fail "merge not reported to the overseer: $(cat "$T/herdr.log" 2>/dev/null)"
}

test_a_report_whose_issue_lookup_fails_still_goes_out() {
  ticket_prs
  merge_the_ticket_pr
  grep -q 'agent prompt overseer .*merged #492' "$T/herdr.log" || fail "merge not reported: $(cat "$T/herdr.log")"
  grep -q "cannot look up #492's issues: gh: HTTP 502" <<<"$OUT" || fail "failure not logged: $OUT"
}

# status.json: the train's state for the work board (tingfinn).
status() { jq -c "$1" "$T/state/merge-train/o_r/status.json"; }

test_writes_status_json_in_landing_order() {
  setup_train
  echo "[$(pr 12 BEHIND), $(pr 11 CLEAN), $(pr 9 BLOCKED)]" >"$T/gh/prs.json"
  checks 9 pass pending; checks 11 pass
  run_train
  got=$(status '[.queue[] | [.pr, .merge_state, .ci, .notify]]')
  [ "$got" = '[[9,"BLOCKED","running","overseer"],[11,"CLEAN","passing","overseer"],[12,"BEHIND","","overseer"]]' ] ||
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

# waiting: the gate left PR 12 waiting for PR 9, which shares a live system with it
waiting() {
  setup_train
  echo '[]' >"$T/gh/prs.json"
  mkdir -p "$T/state/merge-train/o_r" "$T/agent/herr-nilsson"
  echo 'after #9 (live: prod)' >"$T/state/merge-train/o_r/waiting-12"
  echo '- order: #9 #12 live: prod' >"$T/agent/herr-nilsson/o_r.orders.md"
  view 12 OPEN
  view 9 OPEN
  echo '{"data":{"repository":{"pullRequest":{"reviewThreads":{"nodes":[]}}}}}' >"$T/gh/threads.json"
  checks 9 pass
}
view() { echo "{\"state\":\"$2\",\"isDraft\":false,\"mergeable\":\"MERGEABLE\",\"labels\":[],\"closingIssuesReferences\":[],\"changedFiles\":1,\"headRefName\":\"feat/$1\"}" >"$T/gh/view-$1.json"; }
noted() { [ -e "$T/state/merge-train/o_r/waiting-12" ]; }
told() { cat "$T/herdr.log" 2>/dev/null | grep -c 'agent prompt overseer .*your turn #12: .*run the ready gate again'; }

test_tells_a_waiting_pr_its_turn_once() {
  waiting
  run_train
  noted || fail "dropped the note while #9 can still land"
  [ "$(told)" = 0 ] || fail "told early: $(cat "$T/herdr.log")"
  view 9 MERGED
  run_train
  noted && fail "kept the note"
  run_train
  [ "$(told)" = 1 ] || fail "told $(told) times: $OUT $(cat "$T/herdr.log" 2>/dev/null)"
}

test_drops_the_note_of_a_waiting_pr_that_is_no_longer_open() {
  local st
  for st in MERGED CLOSED; do
    waiting
    view 12 "$st"
    run_train
    noted && fail "$st: kept the note"
    [ ! -e "$T/herdr.log" ] || fail "$st: told: $(cat "$T/herdr.log")"
  done
}

test_keeps_a_note_it_cannot_check() {
  waiting
  rm "$T/gh/view-9.json"
  run_train
  noted || fail "dropped the note on a failed check"
  [ ! -e "$T/herdr.log" ] || fail "told: $(cat "$T/herdr.log")"
}

test_keeps_the_note_when_the_waiting_pr_cannot_be_read() {
  waiting
  view 9 MERGED
  rm "$T/gh/view-12.json"
  run_train
  noted || fail "dropped the note on a failed read"
  [ ! -e "$T/herdr.log" ] || fail "told: $(cat "$T/herdr.log")"
}

test_rechecks_noted_waits_after_the_rounds_landing_work() {
  waiting
  echo "[$(pr 5 BEHIND)]" >"$T/gh/prs.json"
  run_train
  grep -qx 'pr update-branch 5' "$T/gh-at-note.log" || fail "levelled after the notes: $(cat "$T/gh.log")"
  [ "$(jq -c '[.queue[].pr]' "$T/status-at-note.json")" = '[5]' ] || fail "status written after the notes"
}

test_checks_a_noted_wait_cheaply() {
  waiting
  echo '- order: #9 #8 #12 live: prod' >"$T/agent/herr-nilsson/o_r.orders.md"
  view 8 OPEN
  checks 8 pass
  run_train
  grep -qE 'pr (view|checks) 8' "$T/gh.log" && fail "went past the first blocker: $(cat "$T/gh.log")"
  [ "$(grep -c '^repo view' "$T/gh.log")" = 1 ] || fail "read the repo again: $(cat "$T/gh.log")"
}

cannot_check() { grep -c "#12: cannot check its merge order: .*$1" <<<"$OUT"; }

test_logs_an_order_check_that_fails_once_per_error() {
  waiting
  rm "$T/gh/view-9.json"
  run_train
  [ "$(cannot_check 'cannot read #9')" = 1 ] || fail "not logged: $OUT"
  run_train
  [ "$(cannot_check '')" = 0 ] || fail "logged again: $OUT"
  view 9 OPEN
  rm "$T/gh/checks-9.json"
  run_train
  [ "$(cannot_check "cannot read #9's checks")" = 1 ] || fail "a new error not logged: $OUT"
  checks 9 pass
  run_train
  checks_gone="$T/gh/checks-9.json"
  rm "$checks_gone"
  run_train
  [ "$(cannot_check "cannot read #9's checks")" = 1 ] || fail "not logged after it had passed: $OUT"
}

test_only_a_checked_note_stays_fresh() {
  waiting
  local note=$T/state/merge-train/o_r/waiting-12
  touch -d '1 hour ago' "$note"
  rm "$T/gh/view-9.json"
  run_train
  [ -z "$(find "$note" -mmin -5)" ] || fail "freshened a note it could not check"
  view 9 OPEN
  run_train
  [ -n "$(find "$note" -mmin -5)" ] || fail "a checked note went stale"
}

# The ready gate drops PR 12's note while order.sh reads #9.
drop_note_mid_check() {
  sed -i '2i [ "$1 $2 $3" = "pr view 9" ] \&\& rm -f "$T/state/merge-train/o_r/waiting-12"' "$T/bin/gh"
}

test_does_not_recreate_a_note_dropped_while_it_checked_a_blocked_wait() {
  waiting
  drop_note_mid_check
  run_train
  noted && fail "recreated the dropped note"
  [ "$(told)" = 0 ] || fail "told: $(cat "$T/herdr.log")"
}

test_tells_no_turn_when_the_note_was_dropped_while_it_checked() {
  waiting
  view 9 MERGED
  drop_note_mid_check
  run_train
  [ "$(told)" = 0 ] || fail "told: $(cat "$T/herdr.log")"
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
  [ ! -e "$T/herdr.log" ] || fail "told early: $(cat "$T/herdr.log")"
  for _ in 5 6 7; do run_train; done
  [ "$(grep -c '#9 could not be read for 5 rounds.*HTTP 502' "$T/herdr.log")" = 1 ] || fail "not told once: $(cat "$T/herdr.log")"
}

# A green PR nobody queued: the train runs the ready gate for its owner, spec7-owner, once it has been green 2 minutes.
S() { echo "$T/state/merge-train/o_r/$1"; }
BOX() { echo "$T/state/herr-nilsson/mail/spec7-owner"; }
unqueued() { # unqueued [JQ]: PR 7 on spec/7-x, green, handed over; JQ changes it
  jq -nc '{number: 7, title: "Thing", url: "https://github.com/o/r/pull/7", headRefOid: "sha7", headRefName: "spec/7-x", baseRefName: "main",
    isDraft: false, isCrossRepository: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", labels: [], state: "OPEN",
    changedFiles: 1, closingIssuesReferences: [], autoMergeRequest: null}' | jq -c "${1:-.}" >"$T/gh/view-7.json"
  jq -c '[.]' "$T/gh/view-7.json" >"$T/gh/prs.json"
}
threads() { echo "{\"data\":{\"repository\":{\"pullRequest\":{\"reviewThreads\":{\"nodes\":[$1]}}}}}" >"$T/gh/threads.json"; }
mode() { echo "{\"version\":1,\"merge_mode\":{\"mode\":\"$1\"}}" >"$T/agent/herr-nilsson/o_r.decisions.json"; }
agents() { # agents NAME…: the live ones
  printf '%s\n' "$@" | jq -Rn '{result: {agents: [inputs | select(. != "") | {name: ., pane_id: "w1:\(.)"}]}}' >"$T/agents.json"
}
setup_green() {
  setup_train
  # The gate also asks for the repo's settings, an issue's labels and the PR's files.
  sed -i '/^  "repo view") f=repo.json ;;$/a\  "api repos/o/r") f=settings.json ;;\n  "issue view") f=issue.json ;;\n  "api --paginate") echo "${FILES:-docs/a.md}"; exit ;;' "$T/bin/gh"
  sed -i 's#^case "$1 $2" in "agent list"|#case "$1 $2" in "agent list") cat "$T/agents.json"; exit ;; #; s#; "machine list")#; "machine list")#' "$T/bin/herdr"
  echo '{"allow_auto_merge":true}' >"$T/gh/settings.json"
  echo '{"labels":[]}' >"$T/gh/issue.json"
  mkdir -p "$T/agent/herr-nilsson" "$(BOX)/"{tmp,new,cur}
  echo w1:spec7-owner >"$(BOX)/pane"
  agents spec7-owner
  mode all; threads ''; unqueued
  runs success
}
runs() { echo "[{\"databaseId\":3,\"workflowName\":\"ci\",\"status\":\"completed\",\"conclusion\":\"$1\",\"createdAt\":\"2026-12-20T10:00:00Z\"}]" >"$T/gh/runs.json"; }
later() { sed -i -E 's/ [0-9]+$/ 1000/' "$(S green-since-7)" 2>/dev/null; true; } # the 2 minutes pass
gate_round() { run_train; later; run_train; }
merges() { grep -c '^pr merge 7 --squash --auto' "$T/gh.log"; }
mails() { cat "$(BOX)/new/"*.msg 2>/dev/null; }

test_queues_a_green_pr_nobody_queued_after_two_minutes_and_reports_only_its_merge() {
  setup_green
  run_train; run_train
  [ "$(merges)" = 0 ] || fail "did not wait 2 minutes"
  later; run_train
  [ "$(merges)" = 1 ] || fail "not queued: $OUT"
  grep -q '^pr merge 7 .*--match-head-commit sha7' "$T/gh.log" || fail "not pinned to its head"
  later; run_train; later; run_train
  [ "$(merges)" = 1 ] || fail "queued again on the same head"
  [ -z "$(mails)" ] && [ ! -e "$T/herdr.log" ] || fail "mailed: $(mails) $(cat "$T/herdr.log")"
}

test_a_new_head_starts_the_two_minutes_over() {
  setup_green
  run_train; later
  unqueued '.headRefOid = "sha8"'
  run_train; run_train
  [ "$(merges)" = 0 ] || fail "queued a head that was just pushed"
  later; run_train
  [ "$(merges)" = 1 ] || fail "new head not queued: $OUT"
}

test_leaves_alone_a_pr_that_is_not_handed_over_or_not_green() {
  setup_green
  for change in '.isDraft = true' '.isCrossRepository = true' '.labels = [{name: "Merge-Later"}]'; do
    unqueued "$change"; gate_round; later; run_train
    [ "$(merges)" = 0 ] || fail "queued with $change"
  done
  unqueued
  for ci in failure cancelled; do runs $ci; gate_round; done
  [ "$(merges)" = 0 ] || fail "queued a PR that is not green"
  grep -q 'run rerun' "$T/gh.log" && fail "a look re-ran a run"
  [ -z "$(mails)" ] || fail "mailed: $(mails)"
}

test_a_refusal_of_the_gate_is_told_to_the_owner_once_per_head() {
  setup_green
  threads '{"isResolved":false,"comments":{"nodes":[]}}'
  gate_round; later; run_train
  [ "$(merges)" = 0 ] || fail "queued with an open thread"
  [ "$(mails | grep -c '#7 is green but not queued: not-ready #7: 1 unresolved')" = 1 ] || fail "not told once: $(mails)"
  threads ''
  unqueued '.headRefOid = "sha8" | .labels = [{name: "needs-human"}]'
  gate_round; later; run_train
  [ "$(merges)" = 0 ] || fail "queued a needs-human PR"
  mails | grep -q 'not queued: verify #7' || fail "verify not told: $(mails)"
  unqueued '.headRefOid = "sha9" | .mergeable = "CONFLICTING"'
  gate_round
  [ "$(merges)" = 0 ] || fail "queued a conflicting PR"
  mails | grep -q 'conflicts with main' || fail "conflict not told: $(mails)"
}

test_a_held_pr_is_tried_again_once_the_standing_orders_change() {
  setup_green
  echo '- hold: docs/** release' >"$T/agent/herr-nilsson/o_r.orders.md"
  touch -d '1 hour ago' "$T/agent/herr-nilsson/o_r.orders.md"
  gate_round; later; run_train
  [ "$(merges)" = 0 ] || fail "queued a held PR"
  [ "$(mails | grep -c 'held #7')" = 1 ] || fail "hold not told once: $(mails)"
  : >"$T/agent/herr-nilsson/o_r.orders.md"
  touch -d '1 minute' "$T/agent/herr-nilsson/o_r.orders.md"
  later; run_train
  [ "$(merges)" = 1 ] || fail "not queued once the hold was lifted: $OUT"
}

test_a_pr_waiting_for_a_merge_order_is_queued_after_its_turn() {
  setup_green
  echo '- order: #9 #7 live: prod' >"$T/agent/herr-nilsson/o_r.orders.md"
  view 9 OPEN; checks 9 pass
  gate_round; later; run_train
  [ "$(merges)" = 0 ] && [ -e "$(S waiting-7)" ] || fail "did not wait for #9: $OUT"
  view 9 MERGED
  run_train; later; run_train
  [ "$(merges)" = 1 ] || fail "not queued after its turn: $OUT"
}

test_asks_about_a_merge_once_in_the_owners_name() {
  setup_green
  mode none
  gate_round; later; run_train
  [ "$(merges)" = 0 ] || fail "queued without the yes"
  [ "$(grep -cE 'agent prompt herr-nilsson-r from spec7-owner: decide q[0-9]+: merge #7' "$T/herdr.log")" = 1 ] || fail "not asked once: $(cat "$T/herdr.log")"
}

test_unread_mail_of_the_owner_holds_the_question_back_and_stays_unread() {
  setup_green
  mode none
  echo 'from herr-nilsson: instruction i1: do not merge' >"$(BOX)/new/1.msg"
  gate_round
  [ -e "$T/herdr.log" ] && fail "asked anyway: $(cat "$T/herdr.log")"
  mails | grep -q 'do not merge' || fail "took the owner's mail"
  for _ in 2 3 4 5 6; do later; run_train; done
  [ "$(grep -c 'herr-nilsson-r .*#7 is green and waits: spec7-owner has had unread mail' "$T/herdr.log")" = 1 ] || fail "herr-nilsson not told once: $(cat "$T/herdr.log")"
  rm "$(BOX)/new/1.msg"
  later; run_train
  grep -q 'decide q[0-9]*: merge #7' "$T/herdr.log" || fail "not asked once the mail was read: $OUT"
}

test_a_gone_owner_does_not_keep_a_green_pr_waiting() {
  setup_green
  agents other
  gate_round
  [ "$(merges)" = 1 ] || fail "not queued without its owner: $OUT"
  unqueued '.headRefOid = "sha8" | .mergeable = "CONFLICTING"'
  rm "$(S queued-7)" # not the queued PR above
  gate_round
  grep -q 'agent prompt herr-nilsson-r .*#7 is green but not queued: not-ready #7' "$T/herdr.log" || fail "herr-nilsson not told: $(cat "$T/herdr.log")"
  [ -z "$(mails)" ] || fail "told the gone owner: $(mails)"
}

test_a_pr_no_session_owns_is_not_queued_and_told_of_once() {
  setup_green
  echo '{"data":{"repository":{"nameWithOwner":"o/r","p7":{"closingIssuesReferences":{"nodes":[]}}}}}' >"$T/gh/issues.json"
  unqueued '.headRefName = "colleague"'
  gate_round
  unqueued '.headRefName = "colleague" | .headRefOid = "sha8"'
  gate_round
  [ "$(merges)" = 0 ] || fail "queued a PR no session owns"
  [ "$(grep -c 'agent prompt herr-nilsson-r .*#7 is green and not queued, and no session owns it' "$T/herdr.log")" = 1 ] || fail "not told once: $(cat "$T/herdr.log")"
}

test_a_refused_call_is_tried_again_once_github_answers() {
  setup_green
  rm "$T/gh/threads.json"
  sed -i '2a [ "$1 $2" = "api graphql" ] \&\& [ ! -f "$T/gh/threads.json" ] \&\& { echo "gh: API rate limit already exceeded" >\&2; exit 1; }' "$T/bin/gh"
  gate_round; run_train
  [ "$(merges)" = 0 ] || fail "queued without reading the threads"
  grep -q 'ready gate failed: .*#7' <<<"$OUT" || fail "not logged: $OUT"
  threads ''
  run_train
  [ "$(merges)" = 1 ] || fail "not tried again: $OUT"
  # Whose PR it is cannot be read either.
  setup_green
  : >"$T/gh.log"; rm -rf "$T/state/merge-train"
  unqueued '.headRefName = "fix/x"'
  gate_round
  grep -q 'no session owns' "$T/herdr.log" 2>/dev/null && fail "took a failed lookup for no owner"
  [ ! -e "$(S gated-7)" ] || fail "taken as handled"
}

test_a_pr_the_owner_had_gated_or_somebody_took_off_the_train_is_left_alone() {
  setup_green
  mkdir -p "$T/state/merge-train/o_r"
  echo 'sha7 decide' >"$(S gated-7)"
  gate_round
  [ "$(merges)" = 0 ] || fail "ran the gate again after the owner had"
  rm "$(S gated-7)"
  unqueued '.autoMergeRequest = {}'; checks 7 pass
  run_train
  unqueued
  run_train; gate_round
  [ "$(merges)" = 0 ] || fail "queued a PR that was taken off the train"
}

test_a_pr_queued_again_after_a_pull_and_taken_off_is_left_alone() {
  setup_green
  mkdir -p "$T/state/merge-train/o_r"
  echo 'sha6 pulled' >"$(S gated-7)"
  unqueued '.autoMergeRequest = {}'; checks 7 pass
  run_train
  unqueued
  run_train; gate_round
  [ "$(merges)" = 0 ] || fail "queued a PR that was taken off after an earlier pull"
}

test_a_failed_list_forgets_nothing() {
  setup_green
  mkdir -p "$T/state/merge-train/o_r"
  echo 'sha7 dequeued' >"$(S gated-7)"
  : >"$T/gh/fail-list"; run_train; rm "$T/gh/fail-list"
  gate_round
  [ "$(merges)" = 0 ] || fail "queued a PR that was taken off the train"
}

test_a_head_that_moves_or_gets_merge_later_after_the_list_is_not_queued() {
  setup_green
  for change in '.headRefOid = "sha8"' '.labels = [{name: "merge-later"}]'; do
    unqueued "$change"; cp "$T/gh/view-7.json" "$T/changed"
    unqueued; run_train; later
    cp "$T/changed" "$T/gh/view-7.json"
    run_train
    [ "$(merges)" = 0 ] || fail "queued with $change"
    [ ! -e "$(S green-since-7)" ] && [ ! -e "$(S gated-7)" ] || fail "$change: does not start over"
  done
  [ -z "$(mails)" ] || fail "mailed: $(mails)"
}

test_notes_go_with_their_pr_and_merge_later_starts_the_time_over() {
  setup_green
  run_train; later
  unqueued '.labels = [{name: "merge-later"}]'; run_train
  unqueued; run_train; run_train
  [ "$(merges)" = 0 ] || fail "the time ran on under merge-later"
  touch "$(S gated-7)" "$(S unowned-7)" "$(S fails-gate-7)" "$(S fails-look-7)"
  echo '[]' >"$T/gh/prs.json"
  run_train
  ls "$T/state/merge-train/o_r" | grep -E -- '-7$' && fail "a closed PR left notes"
  true
}

test_unreadable_ci_is_told_after_five_rounds_in_a_row() {
  setup_green
  runs failure
  for _ in 1 2 3; do : >"$T/gh/fail-runs"; run_train; run_train; rm "$T/gh/fail-runs"; run_train; done
  [ -z "$(mails)" ] || fail "told though it could be read in between: $(mails)"
  : >"$T/gh/fail-runs"
  for _ in 1 2 3 4 5 6; do run_train; done
  [ "$(mails | grep -c '#7 waits: its CI could not be read for 5 rounds')" = 1 ] || fail "not told once: $(mails)"
}

test_a_gate_that_keeps_failing_is_told_after_five_rounds() {
  setup_green
  rm "$T/gh/threads.json"
  gate_round
  for _ in 2 3 4; do run_train; done
  [ -z "$(mails)" ] || fail "told early: $(mails)"
  for _ in 5 6; do run_train; done
  [ "$(mails | grep -c '#7 is green and waits: the ready gate failed 5 rounds')" = 1 ] || fail "not told once: $(mails)"
}

test_an_owner_stopped_on_a_usage_limit_does_not_hear_it_alone() {
  setup_green
  said() { jq -nc --arg e "$1" '{type: "message", message: ({role: "assistant"} + if $e != "" then {errorMessage: $e} else {} end)}'; }
  jq --arg f "$T/session.jsonl" '.result.agents[0].agent_session = {kind: "path", value: $f}' "$T/agents.json" >"$T/a" && mv "$T/a" "$T/agents.json"
  threads '{"isResolved":false,"comments":{"nodes":[]}}'
  { said "You've hit your 5-hour limit · resets 4pm (Europe/Oslo)"; said ''; } >"$T/session.jsonl"
  gate_round
  mails | grep -q '#7 is green but not queued' || fail "an owner that went on was not told: $(mails)"
  [ ! -e "$T/herdr.log" ] || fail "herr-nilsson told too: $(cat "$T/herdr.log")"
  { said ''; said "Quota exceeded — rate limit (five_hour): You've hit your 5-hour limit"; echo '{"type":"message","message":{"role":"user"}}'; } >"$T/session.jsonl"
  unqueued '.headRefOid = "sha8"'
  gate_round
  grep -q 'agent prompt herr-nilsson-r .*not queued: not-ready #7.*spec7-owner, is stopped on a usage limit' "$T/herdr.log" || fail "herr-nilsson not told: $(cat "$T/herdr.log")"
}

test_a_herdr_that_does_not_answer_makes_no_owner_gone() {
  setup_green
  rm "$T/agents.json"
  threads '{"isResolved":false,"comments":{"nodes":[]}}'
  gate_round
  mails | grep -q '#7 is green but not queued' || fail "owner not told: $(mails) $(cat "$T/herdr.log")"
}

test_the_owner_is_not_sent_to_a_gate_the_train_runs() {
  setup_green
  mode none
  echo '- order: #9 #7 live: prod' >"$T/agent/herr-nilsson/o_r.orders.md"
  view 9 OPEN; checks 9 pass
  gate_round
  view 9 MERGED
  run_train; later; run_train
  [ -z "$(mails)" ] || fail "sent to the gate as well: $(mails)"
  [ "$(grep -c 'decide q[0-9]*: merge #7' "$T/herdr.log")" = 1 ] || fail "not asked once: $(cat "$T/herdr.log")"
}

test_ci_green_refuses_a_look_at_no_head() {
  setup_green
  PATH="$T/bin:$PATH" bash "$(dirname "$TRAIN")/ci-green.sh" --look "" 7 >/dev/null 2>"$T/err"
  [ $? = 2 ] && grep -q '^usage' "$T/err" || fail "took an empty head: $(cat "$T/err")"
}

test_a_pr_refused_before_its_wait_is_queued_after_its_turn() {
  setup_green
  threads '{"isResolved":false,"comments":{"nodes":[]}}'
  gate_round
  grep -q '^sha7 not-ready' "$(S gated-7)" || fail "not refused: $OUT"
  threads ''
  echo '- order: #9 #7 live: prod' >"$T/agent/herr-nilsson/o_r.orders.md"
  view 9 OPEN; checks 9 pass
  (cd "$T" && PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" PI_CODING_AGENT_DIR="$T/agent" bash "$(dirname "$TRAIN")/ready-gate.sh" 7) | grep -q '^waiting #7' || fail "the owner's run does not wait"
  view 9 MERGED
  run_train; later; run_train
  [ "$(merges)" = 1 ] || fail "waits with nobody told: $OUT"
}

test_red_ci_ends_a_row_of_failed_gates() {
  setup_green
  rm "$T/gh/threads.json"
  gate_round; run_train; run_train
  runs failure; run_train; runs success
  gate_round; run_train; run_train
  [ -z "$(mails)" ] || fail "told though the row was broken: $(mails)"
}

test_unreadable_ci_of_a_gone_owner_is_told_to_herr_nilsson() {
  setup_green
  agents other
  : >"$T/gh/fail-runs"
  for _ in 1 2 3 4 5; do run_train; done
  grep -q 'agent prompt herr-nilsson-r .*#7 waits: its CI could not be read.*spec7-owner, is gone' "$T/herdr.log" || fail "herr-nilsson not told: $(cat "$T/herdr.log")"
}

test_a_pr_that_waits_right_after_leaving_the_train_is_queued_after_its_turn() {
  setup_green
  unqueued '.autoMergeRequest = {}'; checks 7 pass
  run_train
  unqueued
  echo '- order: #9 #7 live: prod' >"$T/agent/herr-nilsson/o_r.orders.md"
  view 9 OPEN; checks 9 pass
  (cd "$T" && PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" PI_CODING_AGENT_DIR="$T/agent" bash "$(dirname "$TRAIN")/ready-gate.sh" 7) | grep -q '^waiting #7' || fail "the owner's run does not wait"
  run_train
  view 9 MERGED
  run_train; later; run_train
  [ "$(merges)" = 1 ] || fail "waits with nobody told: $OUT"
}

test_a_notify_given_as_a_live_pane_is_not_gone() {
  setup_green
  echo '{"data":{"repository":{"nameWithOwner":"o/r","p7":{"closingIssuesReferences":{"nodes":[]}}}}}' >"$T/gh/issues.json"
  unqueued '.headRefName = "colleague"'
  : >"$T/gh/fail-runs"
  for _ in 1 2 3 4 5; do run_train --notify w1:spec7-owner; done
  grep -q 'agent prompt w1:spec7-owner .*#7 waits: its CI could not be read' "$T/herdr.log" || fail "not told: $(cat "$T/herdr.log")"
}

own_gate() { # own_gate OUTCOME: the owner runs the gate on #7
  (cd "$T" && PATH="$T/bin:$PATH" XDG_STATE_HOME="$T/state" PI_CODING_AGENT_DIR="$T/agent" bash "$(dirname "$TRAIN")/ready-gate.sh" 7) | grep -q "^$1 #7" || fail "the owner's run is not $1"
}
wait_for_9() { echo '- order: #9 #7 live: prod' >"$T/agent/herr-nilsson/o_r.orders.md"; view 9 OPEN; checks 9 pass; }

test_a_waiting_pr_queued_by_hand_and_taken_off_stays_off() {
  setup_green
  wait_for_9; own_gate waiting
  unqueued '.autoMergeRequest = {}'; checks 7 pass
  run_train
  unqueued; run_train
  view 9 MERGED
  gate_round; gate_round
  [ "$(merges)" = 0 ] || fail "queued a PR that was taken off"
}

test_a_pr_held_right_after_leaving_the_train_is_queued_once_the_hold_is_gone() {
  for lift in empty delete; do
    setup_green
    rm -rf "$T/state/merge-train"; : >"$T/gh.log"
    unqueued '.autoMergeRequest = {}'; checks 7 pass
    run_train
    unqueued
    echo '- hold: docs/** release' >"$T/agent/herr-nilsson/o_r.orders.md"
    own_gate held
    gate_round
    if [ $lift = delete ]; then rm "$T/agent/herr-nilsson/o_r.orders.md"
    else : >"$T/agent/herr-nilsson/o_r.orders.md"; touch -d '1 minute' "$T/agent/herr-nilsson/o_r.orders.md"; fi
    gate_round
    [ "$(merges)" = 1 ] || fail "not queued once the hold was gone ($lift): $OUT"
  done
}

test_a_failed_look_at_a_pr_that_left_the_train_loses_no_wait() {
  setup_green
  unqueued '.autoMergeRequest = {}'; checks 7 pass
  run_train
  unqueued
  wait_for_9; own_gate waiting
  view 9 MERGED
  # Only the look for a PR that left the train asks forge for all three.
  sed -i '1a [ "$1" = api ] \&\& [ -e "$T/gh/fail-left" ] \&\& tr "\\0" " " <"/proc/$PPID/cmdline" | grep -q "pr view 7 --json state,headRefName,headRefOid" \&\& { echo hit >>"$T/gh/left-hits"; exit 1; }' "$T/bin/gh"
  : >"$T/gh/fail-left"; run_train
  [ -e "$T/gh/left-hits" ] || fail "the look did not fail"
  [ -e "$(S waiting-7)" ] || fail "the wait is lost"
  rm "$T/gh/fail-left"
  run_train; gate_round
  [ "$(merges)" = 1 ] || fail "waits with nobody told: $OUT"
}

test_a_note_made_while_the_train_lists_its_prs_is_kept() {
  setup_green
  unqueued '.autoMergeRequest = {}'; checks 7 pass
  run_train
  sed -i '2a [ "$1 $2" = "pr list" ] \&\& { sleep 0.05; echo "after #9" >"$T/state/merge-train/o_r/waiting-7"; }' "$T/bin/gh"
  view 9 OPEN; wait_for_9
  run_train
  [ -e "$(S waiting-7)" ] || fail "a wait newer than the list is lost"
}

test_a_pr_pushed_to_and_taken_off_before_the_next_list_stays_off() {
  setup_green
  own_gate queued
  unqueued '.headRefOid = "sha8"' # never listed as queued
  run_train; gate_round; gate_round
  grep -qx 'sha8 dequeued' "$(S gated-7)" || fail "not noted as taken off: $(cat "$(S gated-7)")"
  [ "$(merges)" = 1 ] || fail "queued a head pushed before the PR was taken off"
}

# A Gitea repo as the train tells one: `forge repo key` puts a host before the name. The rest is the fake gh's.
setup_gitea_train() {
  setup_train
  local skill=$(dirname "$TRAIN") real
  real=$(cd "$skill/../../../scripts/bin" && pwd)/forge
  mkdir -p "$T/copy/skills/pibbi" "$T/copy/scripts/bin"
  cp -r "$skill" "$T/copy/skills/pibbi/"
  cp -r "$skill/../herr-nilsson" "$T/copy/skills/pibbi/"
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
