# Spec #603: every retro reviews the whole setup

- Spec: https://github.com/daveHylde/Pibbi/issues/603
- Worktree: /home/david/repos/Pibbi.spec-603-retro-reviews-whole-setup
- Owner: spec603-owner, reports to herr-nilsson-pibbi
- Last local check: green, typecheck and the tickets' own test files (aa47104). Draft PR CI: red at the push after #606 (shard 3: verify-gate guard test, jiti left in temp).
- Next step: build #607, then #608 and #611 beside #609, last #610.
- Open decisions: none.
- Order i731796 (24 Dec): no ticket runs `scripts/targeted-check.ts`; typecheck bare, then only the test files it touches, in one `heavy`. A job above size M, `verify_gate` included, waits for herr-nilsson's turn mail.
- Retro note to file: the targeted check fell back to the whole suite for #604 and ran it outside `heavy`, so nine test Giteas queued for 8 cores each.

## State

- Done: #604 (merged; report 23-25 s on real logs, 506 MB peak)
- Done: #606 (merged)
- Done: #605 (merged; 39 s, 778 MB on real logs)
- In progress: #607
- In progress: CI fix (606-ci-fix): verify-gate guard test and jiti left in temp, shard 3
- Waiting: #608 (#607)
- Waiting: #609 (#606, #607)
- Waiting: #610 (#608, #609)
- Waiting: #611 (#607)
