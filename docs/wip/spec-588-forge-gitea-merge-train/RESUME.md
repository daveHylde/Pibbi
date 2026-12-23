# Spec #588: Pibbi's tools work in a repo on Gitea

Spec: https://github.com/daveHylde/Pibbi/issues/588
Worktree: /home/david/repos/Pibbi.spec-588-forge-gitea-merge-train (second branch; the first, PR #612, is merged)

## State

- Done: #590
- Done: #591
- Done: #592
- Done: #593
- In progress: #594 (built and pushed on 594-forge-merge-train, a27d76c; not merged here, no full check or review)
- To do: #595 (no code yet, findings in spec-588-notes/595.md)
- Blocked: #596 (#594, #595)

PR #612 (#590-#593) merged 23 Dec as 0fbcaa8; main's CI is green, its worktree and branch are gone.
#594-#596 go on this branch, a second PR (Closes #588 there); Jobbi#3246 needs #594 and #595. #643 is merged, so #595 can be built after main is in.
PAUSED 23 Dec 16:30 (i731369, David: focus on 640, 685, 686, 688, 689). Start nothing until told.
Next then: merge main, merge 594-forge-merge-train here, build #595, then #596. Low review leftovers: 593.md and the comment on #596.
Every implementer reads brief.md in ~/.pi/agent/herr-nilsson/spec-588-notes. No local full check: only in verify_gate at the end.

CI: run 51331059482 hung once on `pi latest` until the 30-minute cap, cause unknown. Run 51352946660 (ce253db, #590-#592 and
main) passed on both pi versions. #593 puts limits on the waits in test/gitea.ts; hangs again -> Diagnoser.
`no docs/wip on main` is red until this file goes.

`forge pr threads|reply|resolve` checked against real GitHub: queries valid, a bogus id refused.
A push after auto-merge is on lands once its checks pass, on Gitea as on GitHub (`--match-head-commit` counts only when
it is turned on): same behaviour, nothing to close.

Open decisions: none.

Overlap with #686 (approvals in `scripts/work-order.ts`) and #640 (`scripts/slots.ts`): other lines, the second one merges.
