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
- In progress: dotfiles part, Implementer `away-heavy-b`, worktree `~/repos/dotfiles.684-heavy-away-b`, branch
  `wip/pibbi-684-b`. It merges `origin/wip/pibbi-643` (396c9d4; #640 knows of no further change to `heavy`)
- The first builder (`away-heavy`, branch `wip/pibbi-684`, worktree `dotfiles.684-heavy-away`) went silent at 16:11 with
  that merge half done. Leave its worktree alone until the second one is done, then remove both it and the branch
