### Fixed

- **Pibbi's test runs no longer flood the machine's heavy line (#747).** Run outside `heavy`, each Gitea test queued a job of its own, so one `check:diff`, or a targeted check that fell back to the whole suite, could put nine large jobs in line. Where `heavy` is on PATH and `CI` is unset, `npm test`, `test:go`, `check:diff` and the targeted check now stop before any test and say to put `heavy` in front of the whole command. Verified by `test/own-tmp.test.ts`, `test/test-limit.test.ts` and `test/targeted-check.test.ts`.
