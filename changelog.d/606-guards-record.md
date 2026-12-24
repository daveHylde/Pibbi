### Added

- **Guards and nudges record when they fire (#606).** Each time an extension blocks or rewrites a tool call or its result, or nudges the model, it adds a `guard` line with its name, and no content, to the local usage stats; `/pibbi stats` counts them. Nothing to do; recording starts on update. Verified by `test/guard-record-check.test.ts` and `test/drain.test.ts`.
