### Fixed

- **slim-sync no longer runs over and over (#620).** A subagent starts no fix run and leaves the drift report
  alone, each drift set keeps its own 6-hour wait, a second copy exits 2 at once
  and does not count as a try, the typecheck and tests go
  through `heavy` where the machine has it and stop after 30 minutes, and making the worktree no longer moves the checkout the script
  runs from. Verified by `test/slim-auto-sync.test.ts` and `test/slim-sync.test.ts`.
