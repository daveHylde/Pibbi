### Added

- **CI watch, failed logs and reruns work in a Gitea repo (#593, spec #588).** `forge` has `run list`, `run view` (`--log-failed`), `run rerun`, `run cancel` and `pr checks --watch` there, on Gitea Actions. `ci-watch.sh` and the merge train's `ci-green.sh` call `forge`, so they wait for and judge CI on both forges; a commit status with no Actions run counts too. In a GitHub repo nothing changes. Verified by `test/forge-run.test.ts` and `test/ci-watch.test.ts`.
