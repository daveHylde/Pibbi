### Changed

- **`!`, `!!`, the verify gate and wizard steps have the command cap too (#762).** They run under the same cap on processes and memory as the bash tool, and a stop at it is reported with the limit reached. A check stopped at its cap leaves the round not verified and is not recorded as a failed test; a wizard step's stop is in its stage log. Interrupting a wizard step now also ends processes that had left its process group. Without a user systemd they run as before. Nothing to do. Verified by `test/bang-panel.test.ts`, `test/verify-gate.test.ts` and `test/wizard-step.test.ts`.
