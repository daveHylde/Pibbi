### Changed

- **A green PR no longer waits for its session to queue it (#689).** Queueing took one more turn of the owner session, so a PR waited up to half an hour while that session was busy, idle or out of usage. The merge train now runs the ready gate itself, without `--yes`, once a PR has been green for 2 minutes on the same head. Drafts, PRs labelled `merge-later` and PRs no session owns are left alone, and every refusal of the gate holds. The owner is told what is missing, or herr-nilsson when that session is gone or stopped on a usage limit. **Label a green PR that must wait, for example for a live step, `merge-later`.** Verified by `test/merge-train.test.ts` and `test/ready-gate.test.ts`.

### Fixed

- **CI watch judges a cancelled check only once no run is unfinished (#689).** A run replacing a cancelled one was reported red too early. It is green when the latest run of each workflow passed, and a red mail names the failed or cancelled checks. Verified by `test/ci-watch.test.ts`.
- **The merge train says so when a queued PR cannot be read (#689).** Such a PR holds up the ones behind it, and nobody was told. Its owner is now told after 5 rounds. Verified by `test/merge-train.test.ts`.
