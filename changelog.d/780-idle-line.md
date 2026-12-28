### Changed

- **Breaking: The `heavy` line is arrival order (#780).** Spec order, herdr lookups and `slots.ts line refresh` are
  gone. A job that fits still passes one that does not, one that has waited 10 minutes gets room saved, and
  `HEAVY_FRONT` still works. A waiting job's `line wait` now speaks only when its answer changes and every 30 seconds,
  so 12 waiting jobs use under 0.2 cores together (measured by
  hand on a private line: 0.078 cores over 60 s). The line is shared in `sizes/line.json` beside the slots, and
  `slots.ts status --json` lists every user's waiting jobs, each with `saving` when room is held for it. Verified by
  `test/slot-line.test.ts` and `test/idle-line.test.ts`.
- **Update dotfiles after Pibbi (#780).** The rest is in dotfiles' `heavy`: `heavy --status`, no new job under kernel
  memory pressure or with too little memory available, and a changed `XDG_CONFIG_HOME` no longer changes the machine's
  numbers. Run `pi update` first, then update dotfiles, then run dotfiles' `system/ci-runner/setup` again where there is
  a CI runner.
