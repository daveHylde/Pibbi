### Fixed

- **The verify gate names the cause when git cannot snapshot the working tree (#546).** A full temp directory made the snapshot fail and `task_done` skipped the repo as "no diff"; the round now answers not verified and names the temp directory when it is full. Verified by `test/verify-gate.test.ts`.
- **CI names why a test shard is red when Node cannot report coverage (#771).** A shard step greps `junit.xml` for the coverage-reporting error on failure, and the test sandbox and the away fake wait for a killed process to die before deleting its coverage file, so a truncated file no longer breaks the report. Verified by `test/ci-workflow.test.ts`, `test/sandbox.test.ts` and `test/coverage.test.ts`.
- **Conflict markers in tracked files are named file:line before any test runs (#726).** `scripts/conflict-markers.ts` lists them, and the targeted check and an early CI step run it. Verified by `test/conflict-markers.test.ts`, `test/targeted-check.test.ts` and `test/ci-workflow.test.ts`.
- **`ci-watch.sh` waits out the expected red `no docs/wip on main` check on a draft PR (#772).** Only that check is ignored, only while the PR is a draft; any other red check still ends the watch. Verified by `test/ci-watch.test.ts`.
- **A Gitea test file started directly refuses outside a heavy slot (#791).** `test/gitea.ts` says so and exits before queueing a job, as `scripts/own-tmp.ts` does. Verified by `test/gitea-helper.test.ts`.
- **A failed slim-sync run removes its worktree and local branch, and `slimAutoSync: false` turns the automatic start off (#737).** `/slim-sync` still runs it on demand. Verified by `test/slim-sync.test.ts`, `test/slim-auto-sync.test.ts` and `test/host-setup.test.ts`.
- **The handoff kickoff no longer tells a shipping session to commit its resume note (#557).** The note is committed only when work continues there across sessions; a session that ships the branch keeps it uncommitted and deletes it. Verified by `test/handoff.test.ts` for the note's placement, its untracked state, the terminated handoff and the kickoff naming the note path; the kickoff wording itself is not tested.

### Added

- **The Researcher agent can fetch and search the web (#601).** `web_fetch` and `web_search` join Context7 among its tools, so an exhausted Context7 quota no longer leaves its questions unverified.
