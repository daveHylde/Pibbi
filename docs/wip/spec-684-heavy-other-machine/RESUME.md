# #684: heavy sends a job to another machine

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/684
- Worktree: `/home/david/repos/Pibbi.spec-684-heavy-other-machine`, with Pibbi main merged in (#643 is in main)
- Design: `/home/david/.pi/agent/herr-nilsson/tmp/spec684/contract.md`
- dotfiles part: branch `wip/pibbi-684-b` on `wip/pibbi-643`; nothing goes to the dotfiles main without herr-nilsson
- Next: Pibbi part, then `heavy` in the dotfiles, then one verify_gate, then install and one real check each way
- Install on both machines only after #614 is merged, by herr-nilsson-pibbi

## State

- Done: design posted on the issue; the WireGuard rule stands before ufw's ssh limit on both machines, ssh works both ways
- Done: Pibbi part, merged here from `684-heavy-away`; targeted tests and tsc pass; not reviewed, no real run yet
- Go on since 23 Dec 18:1x (i731404). Pibbi main is merged in, with #643 (PR #652)
- In progress: dotfiles part, Implementer `away-heavy-c` on `wip/pibbi-684-b`, worktree `~/repos/dotfiles.684-heavy-away-b`,
  with `wip/pibbi-643` at 4e601ba merged in. Nothing goes live, nothing to the dotfiles main

- In progress: fixes from the review of the Pibbi part, Implementer `away-fixes`, worktree `Pibbi.684-review-fixes`, branch
  `684-review-fixes`; merge it here only when no `heavy` test runs against this worktree

## Left

1. `tests/heavy/line` on `wip/pibbi-684-b`: 156 ok, 1 FAIL ("nor a new one by old ones", under "old and new side by
   side"), then cut off by a 420 s limit. Rerun with more time, and run it on `origin/wip/pibbi-643` too: is it ours?
2. `tests/heavy/away` and `tests/heavy/run`: not run since the merge (before it, on the first builder's version: pass)
3. `tests/heavy/away` lacks: no `heavy-away.ts` and no node; no `send` while `verb` is empty; line given up after 60 s
   of silence while `send` runs. shellcheck warnings: compare with the base
4. One real job each way between desktop and laptop, review, one verify_gate, PR
