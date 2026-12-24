### Added

- **`verify_gate` uses CI's result for the full check (#733).** Name your CI checks in `pibbi.verifyGate.ciChecks`: when all of them passed on HEAD, `verify_gate` counts that as the full check and does not run it again locally, on a draft PR or none too. With uncommitted changes, a changed workflow file or anything but green, it runs locally as before. Unset, nothing changes. Verified by `test/verify-gate.test.ts` and `test/ci-workflow.test.ts`.
