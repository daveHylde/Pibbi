### Added

- **One command updates a machine (#789).** `pibbi-update` runs `pi update --extensions`, says the Pibbi version the machine had and has, and lists the running sessions that still use the old code, by folder and herdr pane, those with no record of their code as unknown. It restarts no session, and a failed update exits 1. `scripts/pibbi-setup` offers to link it into `~/.local/bin`. Verified by `test/pibbi-update.test.ts`, `test/host-setup.test.ts` and `test/core-rules.test.ts`.
