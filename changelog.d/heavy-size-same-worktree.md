### Changed

- **A heavy job is sized by its own worktree first.** `slots.ts line size` looks at the last 2 successful runs of the same command in the same folder before the last 10 anywhere in the repo, so one big branch no longer makes `nx affected` reserve 12 cores on every small one and wait in line for them. A first run in a worktree is sized as before, and a failed or held-back run still raises the size. Replayed on 192 `nx affected` runs in Jobbi: 85 instead of 143 were given more than they needed, 16 instead of 12 less. Nothing to do. Verified by `test/heavy-size.test.ts`.
