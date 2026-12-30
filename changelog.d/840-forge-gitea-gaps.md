### Added

- **`forge` covers three more things on Gitea (#840).** `run view --job <id>` shows one job or its log, `headSha` is a field of `run list` and `run view --json`, and `pr merge --delete-branch` deletes the branch on Gitea, also after an auto-merge; a local branch stays. Verified on a real Gitea by `test/forge-run.test.ts` and `test/forge-pr.test.ts`.

### Changed

- **`forge` picks `origin` first when its host has a tea login (#840).** A clone that kept its former GitHub remote as `upstream` or `github` no longer talks to that old copy. Otherwise the order stays `gh`'s: `upstream`, `github`, `origin`. Verified by `test/forge-gh.test.ts`.
