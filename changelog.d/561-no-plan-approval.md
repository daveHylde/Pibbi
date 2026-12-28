### Changed

- **A wizard runs without a plan approval and asks only for a sign-off (#561, spec #559).** A wizard with one real action of the user's showed three cards. A drafted plan now starts at once; adding, fixing and skipping steps ask nobody and keep their reason. `signoff` (`production` or `irreversible`) replaces `risky`, a step with one asks before each run but a verify, a failing `verify` marks no step failed, and the third failed fix of a step stops the wizard. Verified by `test/wizard.test.ts` and `test/wizard-plan.test.ts`.
