### Added

- **Starting `/implement` or `/implement-spec` marks the issue (#784).** Started on an issue, either skill puts the label `on:<machine>` on it, on GitHub and on Gitea, sets the board's Status on GitHub, and keeps `#123` on the herdr tab. Closing the session removes the label. To name your machines, set `pibbi.machines` in `settings.json` (README, Issue mark). Verified by `test/issue-mark.test.ts`.
