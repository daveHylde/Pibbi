### Added

- **A repo can leave the verify gate's full check to CI (#733).** With
  `pibbi.verifyGate.fullCheckInCi: true`, `verify_gate` runs the targeted check and the
  reviewers, and CI runs the full check from the first push on. Strict branches, branches
  that change a workflow file and a detached HEAD keep the local full check. Off unless set.
  Verified by `test/verify-gate.test.ts`.
