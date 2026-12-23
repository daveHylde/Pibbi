# Spec #588: Pibbi's tools work in a repo on Gitea

Spec: https://github.com/daveHylde/Pibbi/issues/588
Worktree: /home/david/repos/Pibbi.spec-588-forge-gitea-merge-train (second branch; the first is PR #612)

## State

- Done: #590
- Done: #591
- Done: #592
- Done: #593
- In progress: #594 (worktree Pibbi.594-forge-merge-train)
- Blocked: #595 (#643; no code yet, findings in spec-588-notes/595.md)
- Blocked: #596 (#594, #595)

Plan (i731344): PR #612 ships only #590-#593, closes those four and not #588, for Jobbi#3244. Order: merge #593 here,
wait for PR #631 (#614), take main in, delete this file, one verify_gate, CI, ready gate, then mail `progress:`.
#594-#596 go on spec/588-forge-gitea-merge-train, a second PR (Closes #588 there); Jobbi#3246 needs #594 and #595. #595 waits for #643.
Every implementer reads brief.md in ~/.pi/agent/herr-nilsson/spec-588-notes. No local full check: only in verify_gate at the end.

CI: run 51331059482 hung once on `pi latest` until the 30-minute cap, cause unknown. Run 51352946660 (ce253db, #590-#592 and
main) passed on both pi versions. #593 puts limits on the waits in test/gitea.ts; hangs again -> Diagnoser.
`no docs/wip on main` is red until this file goes.

`forge pr threads|reply|resolve` checked against real GitHub: queries valid, a bogus id refused.
Check in #594 or before: Gitea drops the expected head when it schedules an auto-merge, and `forge` only compares the
branch before and after. Try on the container whether a later push cancels the scheduled merge; if not, close that gap.

Open decisions: none.

Overlap with #686 (approvals in `scripts/work-order.ts`) and #640 (`scripts/slots.ts`): other lines, the second one merges.
