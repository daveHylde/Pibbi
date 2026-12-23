# Spec #354: tingfinn driven by the Priority board

- Spec: https://github.com/daveHylde/Pibbi/issues/354; draft PR: https://github.com/daveHylde/Pibbi/pull/545
- Worktree: `/home/david/repos/Pibbi.spec-354-tingfinn-driven-by-board`, branch `spec/354-tingfinn-driven-by-board`
- Started by the dispatcher for herr-nilsson-pibbi; inbox name `spec354-owner`; kickoff: `/implement-spec 354 — started by the dispatcher for herr-nilsson-pibbi: first read the standing orders in /home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md if it exists (its rules bind you; read it again before you queue a merge), then run /home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh claim spec354-owner, your inbox; you report to herr-nilsson-pibbi with /home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh send herr-nilsson-pibbi from spec354-owner: …; decide: is for what herr-nilsson-pibbi can settle, a decision that is the user's you open yourself as a card (ask_user_question) in your own tab, mailing waiting: first; never notify the user. Past ~130k context Pibbi's inbox extension prompts you: hand off to a fresh session at your next natural stop (RESUME.md); a ticket subagent past it returns at its next natural stop with what is left, and a fresh one takes that over. Review once, with verify_gate: no review subagent per ticket or per fix`

## State

- Done: #513
- Done: #510
- Done: #514
- Done: #455
- Done: #511
- Done: #512
- Verify gate: round 1 found 4 problems (fixed in 0829dfd), round 3 passed on 7d8163d. This session had loaded the gate from before #517, so two reviewers read the whole branch by hand: 4 more findings, fixed in 2d706e9. All 8, with the decisions on 5-8, are in `/tmp/spec354-findings.md`.
- `check:diff` passed through `heavy` on the content of 2d706e9, before this file was added.

## Next step

1. `git fetch`; main moved and conflicts or lags → merge `origin/main` in (never rebase), typecheck, run the affected tests.
2. One reviewer (CombinedReviewer) on what no reviewer has read: `git diff 7d8163d..HEAD` plus any new conflict resolution. By the standing orders no repeated gate round is needed, since the full check passed on that commit. Fix findings in one fresh Implementer.
3. Delete this file (and `docs/wip/` when empty), push. Rewrite the body of PR #545 (skill `pr`; keep the `Closes` line; draft at `/tmp/spec354-pr.md`), comment the review reports from the findings file on it, `gh pr ready 545`.
4. CI: `ci-watch.sh 545` in the background as spec-branch § 4 says, end the turn. Green → read the standing orders again, run the ready gate from this worktree.
5. After the merge: remove the worktree, delete `/tmp/spec354-*`, mail `done:`, sweep with /retro note, close the tab last.

## For the done mail

- Filed outside the spec: #546 (the gate says nothing when /tmp is completely full before its check).
- Decided here: an applied record is written when the step is set done after a passed verify, not at the verify's exit 0; `waits_for` stops counting once an item's last `after` is over; the user's quota on /tmp counts beside the file system.
- Seen, not filed: `GOOS=windows go vet` fails in tingfinn's `nilsson` and `train` packages on syscalls this spec does not touch.

## How work runs

- Every test run, a single file too: `flock -o /tmp/spec354-heavy.lock heavy <cmd>`, one at a time, `--test-concurrency=4`. Typecheck, lint and go vet run bare. Ticket subagents do not call `task_done`.
- `skills/pibbi/herr-nilsson/SKILL.md` is near its limit of 16,384 bytes: a merge of main can push it over.

## Open decisions

None. Open PR #521 (#499) overlaps in the wizard and mail.md.
