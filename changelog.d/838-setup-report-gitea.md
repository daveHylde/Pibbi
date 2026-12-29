### Added

- **The setup report counts pull requests and CI on Gitea (#838).** A repo on a Gitea with a tea login now has merged pull requests, time to merge and CI hours per workflow, like one on GitHub. Verified by `test/setup-report.test.ts`, and on a real Gitea by `test/forge-run.test.ts`.

### Fixed

- **`retro-check.ts accept` takes a GitHub repo with its host (#838).** `--repo github.com/<owner>/<name>` was refused as not covered; it now means the same as `<owner>/<name>`. Verified by `test/retro-removals.test.ts`.
