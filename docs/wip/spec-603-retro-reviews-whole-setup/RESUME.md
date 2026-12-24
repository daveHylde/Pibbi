# Spec #603: every retro reviews the whole setup

- Spec: https://github.com/daveHylde/Pibbi/issues/603
- Worktree: /home/david/repos/Pibbi.spec-603-retro-reviews-whole-setup
- Owner: spec603-owner, reports to herr-nilsson-pibbi
- Last local check: green, typecheck and nilsson-inbox/usage-stats tests on the merge of main (fc5177c). Draft PR CI: green but for this note, before that merge.
- Next step: build #607, then #608 and #611 beside #609, last #610.
- Open decisions: none.
- Order i731796 (24 Dec): no ticket runs `scripts/targeted-check.ts`; typecheck bare, then only the test files it touches, in one `heavy`. A job above size M, `verify_gate` included, waits for herr-nilsson's turn mail.
- Retro note filed: evidence added to #747 (whole suite outside `heavy`).

## State

- Done: #604 (merged; report 23-25 s on real logs, 506 MB peak)
- Done: #606 (merged)
- Done: #605 (merged; 39 s, 778 MB on real logs)
- In progress: #607 (work so far in its worktree, second session continues it)
- Waiting: #608 (#607)
- Waiting: #609 (#606, #607)
- Waiting: #610 (#608, #609)
- Waiting: #611 (#607)
