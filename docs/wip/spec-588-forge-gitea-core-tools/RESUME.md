# Spec #588: Pibbi's tools work in a repo on Gitea

Spec: https://github.com/daveHylde/Pibbi/issues/588
Worktree: /home/david/repos/Pibbi.spec-588-forge-gitea-core-tools

## State

- Done: #590
- Done: #591
- Done: #592
- In progress: #593 (worktree Pibbi.593-forge-ci)
- Blocked: #594 (#593)
- Blocked: #595 (#643; started work parked as wip on 595-forge-work-order)
- Blocked: #596 (#594, #595)

Resumed 23 Dec 15:10 on David's yes. #593 first, then #594; #595 after #643 (i731329), then #596. The PR merges after #614 (PR #631).
Every implementer reads brief.md in ~/.pi/agent/herr-nilsson/spec-588-notes. No local full check: only in verify_gate at the end.

CI, unsolved: run 51331059482 (315429e, only #590 in) passed on `pi 1.7.0` in 9 min, but `pi latest` hung in the node
tests until the 30-minute cap, one test process never ending (no docker process was left, so the cause is unknown).
Other branches did not hang. Look at the CI run of this push: hangs again -> Diagnoser; suspects are the waits without
a limit in test/gitea.ts (tea download, image pull) and the new forge tests. `no docs/wip on main` is red until this
file goes.

Check when gh works: `forge pr threads|reply|resolve` against real GitHub (tested with a fake gh only).
Check in #594 or before: Gitea drops the expected head when it schedules an auto-merge, and `forge` only compares the
branch before and after. Try on the container whether a later push cancels the scheduled merge; if not, close that gap.

Open decisions: none.

Overlap with #686 (approvals in `scripts/work-order.ts`) and #640 (`scripts/slots.ts`): other lines, the second one merges.
