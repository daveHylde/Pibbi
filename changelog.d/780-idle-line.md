### Changed

- **Breaking: The `heavy` line is arrival order, and waiting costs next to nothing (#780).** Spec order, herdr lookups
  and `slots.ts line refresh` are gone, and `heavy` no longer falls back to the slot command of another plugin. No new
  job starts under memory pressure or with too little memory available. Upgrade Pibbi first (`pi update`), then
  dotfiles, then run dotfiles' `system/ci-runner/setup` again where there is a CI runner. Verified by
  `test/slot-line.test.ts` and `test/idle-line.test.ts`.
