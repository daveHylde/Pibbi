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
- Done: #594
- Done: #596

i731505: no more verify_gate for this PR (round 1: one vendor-baseline failure, fixed; round 2 never started); CI is the full check. main with #701 is merged in.
Reviewed by one CombinedReviewer at 14e6820: 7 findings. 1, 2, 3, 5 and 7 are fixed, read and merged here, with main at f7d1f39. 4 and 6 are being fixed in ../Pibbi.588-review-fixes
(588-review-fixes). Next: read and merge those fixes, main in, remove docs/wip, text of PR #699, CI, mark ready, ready gate.

PR #612 (#590-#593) merged 23 Dec as 0fbcaa8. The rest goes on this branch in PR #699 (Closes #588, #594-#596, #695).
Go given 23 Dec (i731403). PR #698 (#688) is merged and taken in here. PR #700 (i731421, signal race in forge) is merged and taken in here. The CI hang it was meant for is #702, cause unknown.
i731429, i731440 (the 405 retry when auto-merge is turned on) are done with #594.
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
i731580 (tonight): small one-off commands (no build, at most 2 cores and 2 GB) go through `heavy --size S`; poll no faster than every 30 s.
i731599, i731615 (24 Dec): no L, XL or XXL heavy job and no verify_gate running or waiting 03:15 to 05:15, subagents included: none in line after 02:55, cancel one still waiting at 03:15. S, M, typecheck and reviews go on.
