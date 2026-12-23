# #684: heavy sends a job to another machine

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/684
- Worktree: `/home/david/repos/Pibbi.spec-684-heavy-other-machine`, based on `spec/640-heavy-job-sizes` (merged in 23 Dec; #643 is in it)
- Design: `/home/david/.pi/agent/herr-nilsson/tmp/spec684/contract.md`
- dotfiles part: branch `wip/pibbi-684` on `wip/pibbi-643`; never merge it to the dotfiles main unfinished
- Next: Pibbi part, then `heavy` in the dotfiles, then one verify_gate, then install and one real check each way
- Merge after #640; install on both machines only after #614 is merged, by herr-nilsson-pibbi

## State

- Done: design posted on the issue; the WireGuard rule stands before ufw's ssh limit on both machines, ssh works both ways
- In progress: Pibbi part, Implementer `away-pibbi` (f080fbb7-17f4-455) in `Pibbi.684-heavy-away`, branch
  `684-heavy-away`: tests committed, code written but uncommitted. It merges this branch before it reports
- Then the dotfiles part: the contract's `heavy` section holds what `keep_gate` (dotfiles 4f1f190) means for it. #640 is
  still fixing review findings in `heavy`: base on the newest `origin/wip/pibbi-643`
