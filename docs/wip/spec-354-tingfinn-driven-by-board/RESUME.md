# Spec #354: tingfinn driven by the Priority board

- Spec: https://github.com/daveHylde/Pibbi/issues/354 (tickets #455, #510-#514; #511 waits for #510)
- Worktree: `/home/david/repos/Pibbi.spec-354-tingfinn-driven-by-board`, branch `spec/354-tingfinn-driven-by-board`
- Started by the dispatcher for herr-nilsson-pibbi; inbox name `spec354-owner`; kickoff: `/implement-spec 354 — started by the dispatcher for herr-nilsson-pibbi: first read the standing orders in /home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md if it exists (its rules bind you; read it again before you queue a merge), then run /home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh claim spec354-owner, your inbox; you report to herr-nilsson-pibbi with /home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh send herr-nilsson-pibbi from spec354-owner: …; decide: is for what herr-nilsson-pibbi can settle, a decision that is the user's you open yourself as a card (ask_user_question) in your own tab, mailing waiting: first; never notify the user. Past ~130k context Pibbi's inbox extension prompts you: hand off to a fresh session at your next natural stop (RESUME.md); a ticket subagent past it returns at its next natural stop with what is left, and a fresh one takes that over. Review once, with verify_gate: no review subagent per ticket or per fix`

## State

- Done: #510 (follow-up on branch 510-one-lookup: all waited merges in one GitHub query)
- Done: #513
- In progress: #514
- In progress: #455
- In progress: #512
- In progress: #511

## How work runs

- Every test run, a single file too: `flock /tmp/spec354-heavy.lock heavy <cmd>`, one at a time for the whole session, `--test-concurrency=4`. Typecheck and lint run bare. Ticket subagents do not call `task_done`.
- Each ticket lands as one squashed commit with a `Ticket: #<n>` trailer, pushed to the spec branch.
- `verify_gate`: hold a heavy slot while it runs, and check what its reviewers were given (#517); see the standing orders.

## Next step

Land #510, #513, #514, then start #455, #512, #511; then the verify gate, PR body, CI, ready gate.

## Open decisions

None. Overlaps to merge later: #517 (PR #538, verify-gate), #483 (PR #528, watch.go), #499 (PR #521, wizard and mail.md).
