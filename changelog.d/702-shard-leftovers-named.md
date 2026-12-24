### Fixed

- **A hung CI test shard names the processes it left behind (#702).** The tests no longer strip
  `RUNNER_TRACKING_ID` from what they start, so the CI runner lists those leftover processes, and the slow
  `ci-watch` tests run as four files instead of three, further from the per-file time limit. Nothing for you
  to do. Verified by `test/sandbox.test.ts`.
