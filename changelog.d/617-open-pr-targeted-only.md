### Changed

- **On an open PR a fix gets a targeted check only (#617, spec #614).** In a repo with a targeted check, a small fix to a review comment on an open PR still waited for the full check. Once the branch has a recorded full pass and an open PR that is not a draft, `verify_gate` says go ahead after the targeted check and a review of the fix, and reports the full check as left to CI. No PR, a draft, a failed lookup, or a full check or prove-it-works stage that last failed gives the full check. Verified by `test/verify-gate.test.ts`.
