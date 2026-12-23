### Fixed

- **The ready gate and the merge train read a Gitea repo's standing orders (#588).** Its orders file, merge mode and train state are named with the host, as the work order names them (`forge repo key`), so holds and merge orders stop a pull request there and a GitHub repo of the same owner and name shares nothing with it. GitHub repos keep their names. Verified by `test/forge-merge-train.test.ts` and `test/ready-gate.test.ts`.
