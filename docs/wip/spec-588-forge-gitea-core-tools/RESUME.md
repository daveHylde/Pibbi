# Spec #588: Pibbi's tools work in a repo on Gitea

Spec: https://github.com/daveHylde/Pibbi/issues/588
Worktree: /home/david/repos/Pibbi.spec-588-forge-gitea-core-tools

## State

- Done: #590
- Done: #591
- Done: #592
- Ready: #593 (not started)
- Blocked: #594 (#593)
- Ready: #595 (not started)
- Blocked: #596 (#594, #595)

Stopped 23 Dec by herr-nilsson (i731274: fewer sessions at once); no subagent or job runs. Start nothing until he mails.

Next: remove worktree Pibbi.592-forge-prs (merged here), then #593 and #595 side by side, then #594, then #596.
Every implementer reads brief.md in ~/.pi/agent/herr-nilsson/spec-588-notes. No local full check: only in verify_gate at the end.

Main (#549) is merged in; conflict in test/verify-gate.test.ts resolved, typecheck green, but that test file was stopped
before it finished: run it first. Ticket texts are also in spec-588-notes/tickets/.

CI, unsolved: run 51331059482 (315429e, only #590 in) passed on `pi 1.7.0` in 9 min, but `pi latest` hung in the node
tests until the 30-minute cap, one test process never ending (no docker process was left, so the cause is unknown).
Other branches did not hang. Look at the CI run of this push: hangs again -> Diagnoser; suspects are the waits without
a limit in test/gitea.ts (tea download, image pull) and the new forge tests. `no docs/wip on main` is red until this
file goes.

Check when gh works: `forge pr threads|reply|resolve` against real GitHub (tested with a fake gh only).
Check in #594 or before: Gitea drops the expected head when it schedules an auto-merge, and `forge` only compares the
branch before and after. Try on the container whether a later push cancels the scheduled merge; if not, close that gap.

Open decisions: none.
