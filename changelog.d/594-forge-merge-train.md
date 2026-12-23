### Added

- **The merge train lands PRs in a Gitea repo (#594, spec #588).** The ready gate, the train order and the train call `forge`, so they work on both forges, also with a protected main that requires up-to-date branches and named checks. On Gitea a PR that lacks a required check or approval now reads as `BLOCKED`, so the train takes it off after three rounds instead of waiting for it. In a GitHub repo nothing changes. Verified by `test/forge-merge-train.test.ts`.
