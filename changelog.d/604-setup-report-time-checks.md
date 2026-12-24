### Added

- **The setup report shows where the time goes and what each check catches (#604).** `scripts/setup-report.ts` counts, from the session logs, usage statistics, `heavy`'s job logs and GitHub over REST, with no model, the hours per kind of work, each check's runs, failures and repeats after a pass, reviewer findings and merged pull requests, for the last seven days beside the seven before; as text or with `--json`, for every repo or `--repo` ones. Verified by `test/setup-report.test.ts`.
