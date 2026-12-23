# Spec #588: Pibbi's tools work in a repo on Gitea

Spec: https://github.com/daveHylde/Pibbi/issues/588
Worktree: /home/david/repos/Pibbi.spec-588-forge-gitea-merge-train (second branch; the first, PR #612, is merged)

## State

- Done: #590
- Done: #591
- Done: #592
- Done: #593
- In progress: #595 (595-forge-work-order), #695 (695-forge-jobbi-calls)
- To do: #594 (built on 594-forge-merge-train, a27d76c, before #688; not merged here)
- Blocked: #596 (#594, #595)

PR #612 (#590-#593) merged 23 Dec as 0fbcaa8. The rest goes on this branch in one PR (Closes #588, #594-#596, #695).
Go given 23 Dec (i731403): #595 and #695 first; #594 once spec688-owner's PR (#688, #689; spec/688-pr-state-over-rest) is
merged, as both change the merge train and the ready gate; then #596. Main taken in at c2f8f5b (#686).
Low review leftovers: 593.md and the comment on #596.
Every implementer reads brief.md in ~/.pi/agent/herr-nilsson/spec-588-notes. No local full check: only in verify_gate at the end.

CI: run 51331059482 hung once on `pi latest` until the 30-minute cap, cause unknown. Run 51352946660 (ce253db, #590-#592 and
main) passed on both pi versions. #593 puts limits on the waits in test/gitea.ts; hangs again -> Diagnoser.
`no docs/wip on main` is red until this file goes.

`forge pr threads|reply|resolve` checked against real GitHub: queries valid, a bogus id refused.
A push after auto-merge is on lands once its checks pass, on Gitea as on GitHub (`--match-head-commit` counts only when
it is turned on): same behaviour, nothing to close.

Open decisions: none.

Overlap with #686 (approvals in `scripts/work-order.ts`) and #640 (`scripts/slots.ts`): other lines, the second one merges.

Until David is back (i731413): push and fetch with `git -c url.https://github.com/.insteadOf=git@github.com: push`, no config change.
