### Fixed
- **A stopped `forge` no longer leaves `gh` running.** A `forge` that was stopped in the moment after it handed a command to `gh` ended alone. What `forge` answers itself, such as `pr threads` or `pr view`, still can. Verified by `test/forge-gh.test.ts`.
