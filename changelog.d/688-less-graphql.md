### Changed

- **The board and the dispatcher use less of GitHub's GraphQL quota (#688).** All sessions share one hourly quota, and when it ran out a finished PR waited to merge. tingfinn now reads GitHub and other machines every 5 minutes instead of every 2 (`r` still reads them at once), and the dispatcher reads the issues of dead sessions over REST, which has its own quota. Verified by `test/dispatch.test.ts` and `tingfinn/internal/dash/dash_test.go`.
