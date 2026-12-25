### Changed

- **`verify_gate` takes the targeted check from CI too (#766).** When the checks named in `pibbi.verifyGate.ciChecks` passed on HEAD, `verify_gate` no longer runs the targeted check locally: the round goes straight to the reviewers, and the report says CI passed the full check on the commit. The conditions for trusting CI are unchanged, and `task_done` and `/verify` still run their checks. Name `ciChecks` only where those runs cover the targeted check too. Verified by `test/verify-gate.test.ts`.
