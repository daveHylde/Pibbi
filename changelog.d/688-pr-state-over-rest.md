### Changed

- **PR and check state is read over GitHub's REST API (#688).** The ready gate, the merge train and the CI watch asked GraphQL, whose hourly quota all sessions share, so a green PR could wait for the quota to reset. `forge` now answers `pr view`, `pr list`, `pr checks`, `pr update-branch`, `issue view` and `repo view` over REST where REST has every field asked for. Review threads, the issues a PR closes and turning auto-merge on still need GraphQL. Verified by `test/forge-rest.test.ts`.

### Fixed

- **A merge no longer skips CI on main (#688).** The ready gate, `/shippediduda` and the merge train's manual queueing give the squash commit a message of its own, without `[skip ci]` and its other spellings; GitHub's default quoted them from the branch's commits. The ready gate also merges only the head whose CI it read, so a push in between cannot merge untested. Verified by `test/ready-gate.test.ts` and `test/forge-rest.test.ts`.
- **The merge train leaves a PR alone when its checks or merge state cannot be read (#688).** It counted as having none running, and was pulled from the train after three rounds. Verified by `test/merge-train.test.ts`.
- **CI watch no longer mails green when a check was cancelled (#688).** It says red and names the check. Verified by `test/ci-watch.test.ts`.
