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

Paused 23 Dec 13:58 for a reboot; no subagent or job was running. Go on once herr-nilsson mails after it.

Next: remove worktree Pibbi.592-forge-prs (merged here), then #593 and #595 side by side, then #594, then #596.
Every implementer reads brief.md in ~/.pi/agent/herr-nilsson/spec-588-notes. No local full check: only in verify_gate at the end.

Not done on GitHub yet (logins gone since 13:42 on 23 Dec): push this branch, tick #591 and #592 in PR #612, look at CI there
(first run of the Docker tests). Ticket texts are copied to spec-588-notes/tickets/.

Check when gh works: `forge pr threads|reply|resolve` against real GitHub (tested with a fake gh only).
Check in #594 or before: Gitea drops the expected head when it schedules an auto-merge, and `forge` only compares the
branch before and after. Try on the container whether a later push cancels the scheduled merge; if not, close that gap.

Open decisions: none.
