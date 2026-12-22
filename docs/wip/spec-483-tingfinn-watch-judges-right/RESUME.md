# Spec #483: tingfinn's watch judges sessions right

- Spec: https://github.com/daveHylde/Pibbi/issues/483 (the owner comment fixes the order and what "parked" means)
- Worktree: `/home/david/repos/Pibbi.spec-483-tingfinn-watch-judges-right`, branch `spec/483-tingfinn-watch-judges-right`
- Started by the dispatcher for herr-nilsson-pibbi; inbox name `spec483-owner`; kickoff: `/implement-spec 483`
- Standing orders: `/home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md` (read again before the ready gate)

## State

- In progress: #477 (branch `477-own-work-is-progress`, unpushed: built and checked; last fix: scan for subagent logs once per round, not once per session)
- Next: #428 (after #477)
- Blocked: #457 with #489, one ticket branch (until PR #471 merges; then merge `origin/main` in first)

## Next step

Land #477, open the draft PR closing 483, 477, 428, 457 and 489, then build #428.

## Open decisions

None. #493 is not in this spec.

## Orders from herr-nilsson (22 Dec)

- The verify gate can pass without reviewing tickets landed by fast-forward or merge (#517). Before the ready gate, compare what its reviewers were given with `git diff --shortstat origin/main...HEAD`. "No changes" or a smaller diff counts as not reviewed: start the reviewers by hand on the whole diff and fix what they find.
- Machine load (David: "we should never be overloaded"): every test run, a single file too, goes through `heavy`, one at a time in this session, subagents included, with `--test-concurrency=4`. Only typecheck and lint run bare. Put this in every ticket subagent's brief.
- `verify_gate` runs the full tests outside `heavy`: hold one heavy slot while it runs (`heavy sleep 1800 &`, keep the PID, start the gate only once the slot is taken, end the sleep after). Skip a repeat round when the full check passed through `heavy` on that commit: CI plus one reviewer on the changes since the last review is enough. Ticket subagents do not call `task_done`, whose gate runs the check outside `heavy` too.
