# #684: heavy sends a job to another machine

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/684
- Worktree: `/home/david/repos/Pibbi.spec-684-heavy-other-machine`, based on `643-room-and-holding`
- Design: `/home/david/.pi/agent/herr-nilsson/tmp/spec684/contract.md`
- dotfiles part: branch `wip/pibbi-684` on `wip/pibbi-643`; never merge it to the dotfiles main unfinished
- First after the restart: post the design on the issue (GitHub's limit was reached), start the builder of the Pibbi part, put the WireGuard rule first in the dotfiles setup script
- Next: Pibbi part, then `heavy` in the dotfiles, then one verify_gate, then install and one real check each way
- Merge after #643; install on both machines only after #614 is merged, by herr-nilsson-pibbi

## State

- In progress: #684 (design done, ticket worktree `Pibbi.684-heavy-away` made and empty; no builder started, the restart refused it)

## Open decisions

- ufw on both machines rejects the 6th new ssh connection in 30 s, before the WireGuard rule. `system/wireguard-firewall/setup` must put the WireGuard rule first; David runs it with sudo on each machine.
