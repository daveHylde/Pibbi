### Fixed

- **A reviewer that never started no longer makes the branch strict (#807).** An unavailable or
  refused strong tier, or an agent type unknown after an update, left a lasting strict mark ("gave no clear `STRICT:` line"), so every later
  round ran the full check. The round is still not verified, its first line now says why the
  reviewer did not start, and a refused start on the tier is not retried. Verified by
  `test/verify-gate.test.ts`.
