### Fixed

- **The verify gate's reviewers run on the profile's strong tier (#807).** They ran on the main session's model and thinking level, so a cheap main model also meant weak reviews. Now they get the strong tier's model and thinking level, retries included; a profile without a strong tier leaves them on the session's model. When the tier's exact model is not available, no reviewer starts, and the report says the round is not verified and why. Verified by `test/verify-gate.test.ts`.
