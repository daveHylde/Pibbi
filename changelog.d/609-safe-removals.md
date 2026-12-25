### Added

- **The retro can suggest removing what is not used (#609).** Only parts unused for 30 days, had by at least 100 sessions, and outside the reviewed list of protected parts (`scripts/retro-protected.ts`) are offered. A part is first made to load on demand; deleting it is a later suggestion. Three attempts to use a removed part bring a card to undo it, and so does a seven-day result with harm: a failed read of its files, or more gate findings, repeated errors, failed tool calls or gate rounds than noise. Verified by `test/retro-removals.test.ts`.

### Changed

- **A retro result says more about what moved the number (#609).** An accepted change saves the setup report's number it should lower and is measured by it, the comment names the other pull requests merged in those two weeks, and two changes aimed at one number in one week are reported as impossible to tell apart. `setup-report.ts` takes `--days <n>`. Verified by `test/retro-removals.test.ts`, `test/retro-measure.test.ts`, `test/dispatch.test.ts`.
