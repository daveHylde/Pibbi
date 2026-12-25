### Added

- **The setup report shows what each part of the setup costs and how much it is used (#605).** `scripts/setup-report.ts` now lists every tool, skill, rule, guard, prompt, agent type, extension, setting and MD file with its size, sessions, cached and new tokens, uses in main sessions and subagents, and last use; the most expensive unused parts come first, and `--sort use` sorts by use. A part whose use leaves no trace is `not measured`, and a setting's value that could be a secret is never printed. Verified by `test/setup-report.test.ts`.
