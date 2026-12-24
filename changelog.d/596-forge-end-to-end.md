### Added
- **A whole spec runs from start to merge on Gitea (#596).** The wizard finds the repository there, the prompt shows its pull request (not on Windows), the verify gate sees an open PR and leaves the last full check to CI, and `/implement-spec` names `forge`. A test fails on a new direct `gh` call in what ships. The README says what a repo on Gitea needs and what does not work there yet. Verified by `test/forge-first-day.test.ts` and `test/gh-calls.test.ts`.

### Fixed
- **`forge` handles two calls `gh` accepts (#596).** A body that starts with `-R` is no longer read as the repository, and on Gitea a fork's pull request is found by `owner:branch`. Verified by `test/forge-gh.test.ts` and `test/forge-pr.test.ts`.
