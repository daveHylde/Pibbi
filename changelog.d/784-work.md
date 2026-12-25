### Added

- **`/work` links a session to an issue (#784).** `/work 123` puts the label `on:<machine>` on the issue, on GitHub and on Gitea, sets the board's Status on GitHub, and keeps `#123` on the herdr tab; `/work` alone lists open issues by Priority, and a session on a branch `123-…` or `spec/123-…` links itself. Closing the session removes the label. To name your machines, set `pibbi.machines` in `settings.json` (README, Work). Verified by `test/work.test.ts`.
