# Spec #588: Pibbi's tools work in a repo on Gitea

Spec: https://github.com/daveHylde/Pibbi/issues/588
Worktree: /home/david/repos/Pibbi.spec-588-forge-gitea-merge-train (second branch; the first, PR #612, is merged)

## State

- Done: #590
- Done: #591
- Done: #592
- Done: #593
- Done: #595
- Done: #695
- In progress: #594 (594-forge-merge-train; being rebuilt on #698)
- Blocked: #596 (#594)

PR #612 (#590-#593) merged 23 Dec as 0fbcaa8. The rest goes on this branch in PR #699 (Closes #588, #594-#596, #695).
Go given 23 Dec (i731403). PR #698 (#688) is merged and taken in here; three tests in test/named-locks.test.ts fail since, their
fake gh does not answer REST: #594's builder fixes them first. PR #700 (i731421, signal race in forge) is merged and taken in here. The CI hang it was meant for is #702, cause unknown.
i731429, i731440: the POST that turns auto-merge on in forge-prs.ts must retry the 405 "try again later", with a limit, while the head is
unchanged, else say the head moved; with a test. In with #594 (its builder has it).
i731435: until about 21:05 on 23 Dec GitHub may refuse REST calls: no retry loops, no stuck mail, build and test locally.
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
