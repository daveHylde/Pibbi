# Spec #603: every retro reviews the whole setup

- Spec: https://github.com/daveHylde/Pibbi/issues/603
- Worktree: /home/david/repos/Pibbi.spec-603-retro-reviews-whole-setup
- Owner: spec603-owner, reports to herr-nilsson-pibbi
- Last local check: green, typecheck and the retro-check and setup-report tests (f6cc0ab). Draft PR CI: running on the push of that merge.
- Next step: merge #608, #609 and #611 as they finish, then #610, then verify_gate (on herr-nilsson's turn mail).
- For the PR body: dotfiles need `"pibbi": { "retroRepos": ["daveHylde/Pibbi", "<dotfiles>", "<product repo>"] }` (#607).
- #610 also: a removal proposed in free text, without the `remove` field, is stopped only by the prompt (#609); code has to catch it.
- For the PR: one real run of `retro-check.ts review --checkout . --repo daveHylde/Pibbi` (#611), after the last ticket.
- Open decisions: none.
- Order i731796 (24 Dec): no ticket runs `scripts/targeted-check.ts`; typecheck bare, then only the test files it touches, in one `heavy`. A job above size M, `verify_gate` included, waits for herr-nilsson's turn mail.
- Retro note filed: evidence added to #747 (whole suite outside `heavy`).

## State

- Done: #604 (merged; report 23-25 s on real logs, 506 MB peak)
- Done: #606 (merged)
- Done: #605 (merged; 39 s, 778 MB on real logs)
- Done: #607 (merged)
- In progress: #608
- Done: #609 (merged)
- Waiting: #610 (#608, #609)
- Done: #611 (merged)
