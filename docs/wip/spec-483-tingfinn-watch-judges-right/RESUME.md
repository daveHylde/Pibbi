# Spec #483: tingfinn's watch judges sessions right

- Spec: https://github.com/daveHylde/Pibbi/issues/483 (the owner comment fixes the order and what "parked" means)
- Worktree: `/home/david/repos/Pibbi.spec-483-tingfinn-watch-judges-right`, branch `spec/483-tingfinn-watch-judges-right`
- Started by the dispatcher for herr-nilsson-pibbi; inbox name `spec483-owner`; kickoff: `/implement-spec 483`
- Standing orders: `/home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md` (read again before the ready gate)

## State

- Done: #477
- Done: #428
- Done: #457 with #489

## Next step

Verify gate round 1 reviewed the whole diff at 8f97438: 12 findings, being fixed on branch `483-review-fixes` (the rollout on another machine is left to #547). Then: full check through `heavy`, one reviewer on the changes since that commit, delete this file, rewrite the PR body and post the report, CI, ready gate. Draft PR: #528.

## Open decisions

None. #493 is not in this spec.

## Orders from herr-nilsson (22 Dec)

- The verify gate can pass without reviewing tickets landed by fast-forward or merge (#517). Before the ready gate, compare what its reviewers were given with `git diff --shortstat origin/main...HEAD`. "No changes" or a smaller diff counts as not reviewed: start the reviewers by hand on the whole diff and fix what they find.
- Machine load (David: "we should never be overloaded"): every test run, a single file too, goes through `heavy`, one at a time in this session, subagents included, with `--test-concurrency=4`. Only typecheck and lint run bare. Put this in every ticket subagent's brief.
- `verify_gate` runs the full tests outside `heavy`: hold one heavy slot while it runs (`heavy sleep 1800 &`, keep the PID, start the gate only once the slot is taken, end the sleep after). Skip a repeat round when the full check passed through `heavy` on that commit: CI plus one reviewer on the changes since the last review is enough. Ticket subagents do not call `task_done`, whose gate runs the check outside `heavy` too.
