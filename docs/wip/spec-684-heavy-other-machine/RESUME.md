# #684: heavy sends a job to another machine

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/684
- Worktree: `/home/david/repos/Pibbi.spec-684-heavy-other-machine`, based on `spec/640-heavy-job-sizes` (merged in 23 Dec; #643 is in it)
- Design: `/home/david/.pi/agent/herr-nilsson/tmp/spec684/contract.md`
- dotfiles part: branch `wip/pibbi-684` on `wip/pibbi-643`; never merge it to the dotfiles main unfinished
- Next: Pibbi part, then `heavy` in the dotfiles, then one verify_gate, then install and one real check each way
- Merge after #640; install on both machines only after #614 is merged, by herr-nilsson-pibbi

## State

- Done: design posted on the issue; the WireGuard rule stands before ufw's ssh limit on both machines, ssh works both ways
- Done: Pibbi part, merged here from `684-heavy-away`; targeted tests and tsc pass; not reviewed, no real run yet
- PAUSED 23 Dec 16:25 by David (i731367). Start nothing until herr-nilsson says go on
- Dotfiles part: written, on branch `wip/pibbi-684-b` (f2d8fde, pushed), worktree `~/repos/dotfiles.684-heavy-away-b`,
  with `wip/pibbi-643` at 396c9d4 merged in. Not verified since that merge

## Left

1. `tests/heavy/line` on `wip/pibbi-684-b`: 156 ok, 1 FAIL ("nor a new one by old ones", under "old and new side by
   side"), then cut off by a 420 s limit. Rerun with more time, and run it on `origin/wip/pibbi-643` too: is it ours?
2. `tests/heavy/away` and `tests/heavy/run`: not run since the merge (before it, on the first builder's version: pass)
3. `tests/heavy/away` lacks: no `heavy-away.ts` and no node; no `send` while `verb` is empty; line given up after 60 s
   of silence while `send` runs. shellcheck warnings: compare with the base
4. Merge the newest #640 branch here, one real job each way between desktop and laptop, review, one verify_gate, PR
5. The first builder's version is on `wip/pibbi-684` (f2420d8, pushed; its `line` run: 158 ok, 1 failed), worktree
   `~/repos/dotfiles.684-heavy-away`. Superseded: compare the two `heavy` files once, then remove worktree and branch
