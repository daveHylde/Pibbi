# Spec #603: every retro reviews the whole setup

- Spec: https://github.com/daveHylde/Pibbi/issues/603
- Worktree: /home/david/repos/Pibbi.spec-603-retro-reviews-whole-setup
- Owner: spec603-owner, reports to herr-nilsson-pibbi
- Last local check: green, typecheck and #610's test files (73db19d). Draft PR CI: running on the push of that merge.
- Next step: on herr-nilsson's turn mail: merge main, delete this note, verify_gate, mark PR #748 ready, ready gate. PR body is final.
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
- Done: #610 (merged)
- Done: #611 (merged)
