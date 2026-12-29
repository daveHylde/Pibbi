### Added

- **The verify gate takes CI's result on Gitea too.** `forge api` answers a commit's check runs there, so `pibbi.verifyGate.ciChecks` works as on GitHub: green jobs on HEAD stand for the check, and nothing runs locally. Name a job as `forge pr checks` shows it, e.g. `Checks / test (pull_request)`. A change under `.gitea/workflows/` now counts as a workflow change, as under `.github/workflows/`: CI's result does not count on that branch and it gets both reviewers. Verified by `test/forge-run.test.ts` and `test/verify-gate.test.ts`.
