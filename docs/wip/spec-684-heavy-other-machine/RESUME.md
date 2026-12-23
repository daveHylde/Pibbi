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
- Go on since 23 Dec 18:1x (i731404). Pibbi main merged in at c2f8f5b
- Done: Pibbi part reviewed, every finding fixed and merged here
- Done: dotfiles part on `wip/pibbi-684-b` (2d11240, pushed), worktree `~/repos/dotfiles.684-heavy-away-b`; `line` 172,
  `away` 92, `run` 54 checks pass, `away` also against this branch with the review fixes
- In progress: review of the dotfiles part, and the verify_gate on this branch

## Left

1. Fix what the review and the gate find
2. One real job each way between desktop and laptop. Waits for David: the ssh agent is empty (KeePassXC locked), so the
   laptop refuses the desktop. The merge waits for this
3. PR. Push and fetch over HTTPS until David is back (i731414)
4. herr-nilsson decides when `heavy` goes live, with #643's; then `"away"` in each machine file
