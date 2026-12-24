# Spec #603: every retro reviews the whole setup

- Spec: https://github.com/daveHylde/Pibbi/issues/603
- Worktree: /home/david/repos/Pibbi.spec-603-retro-reviews-whole-setup
- Owner: spec603-owner, reports to herr-nilsson-pibbi
- Last local check: green, typecheck and the test files of #608 and #609 (5c11633). Draft PR CI: running on the push of that merge.
- Next step: merge #610, one real `review` run for the PR, delete this note, then verify_gate (on herr-nilsson's turn mail).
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
- Done: #608 (merged)
- Done: #609 (merged)
- In progress: #610 (built at 6c0d0a0; my review sent it back: limits on fixes without a card, loops in subagent sessions)
- Done: #611 (merged)
