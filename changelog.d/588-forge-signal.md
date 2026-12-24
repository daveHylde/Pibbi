### Fixed
- **A stopped `forge` no longer leaves `gh` running.** A `forge` that was stopped in the moment after it handed a command to `gh` ended alone. That holds for the thread commands (`pr threads`, `pr reply`, `pr resolve`) too. The reads `forge` answers over REST, such as `pr view`, still can. Verified by `test/forge-gh.test.ts`.
