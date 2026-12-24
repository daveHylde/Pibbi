# Spec #603: every retro reviews the whole setup

- Spec: https://github.com/daveHylde/Pibbi/issues/603
- Worktree: /home/david/repos/Pibbi.spec-603-retro-reviews-whole-setup
- Owner: spec603-owner, reports to herr-nilsson-pibbi
- Last local check: green, typecheck and the tests of #607 (7be61e8). Draft PR CI: running on the push of that merge.
- Next step: merge #608, #609 and #611 as they finish, then #610, then verify_gate (on herr-nilsson's turn mail).
- For the PR body: dotfiles need `"pibbi": { "retroRepos": ["daveHylde/Pibbi", "<dotfiles>", "<product repo>"] }` (#607).
- Open decisions: none.
- Order i731796 (24 Dec): no ticket runs `scripts/targeted-check.ts`; typecheck bare, then only the test files it touches, in one `heavy`. A job above size M, `verify_gate` included, waits for herr-nilsson's turn mail.
- Retro note filed: evidence added to #747 (whole suite outside `heavy`).

## State

- Done: #604 (merged; report 23-25 s on real logs, 506 MB peak)
- Done: #606 (merged)
- Done: #605 (merged; 39 s, 778 MB on real logs)
- In progress: #607 (merged; left: the retro's own tokens and hours as a line in the report)
- In progress: #608
- In progress: #609
- Waiting: #610 (#608, #609)
- In progress: #611
