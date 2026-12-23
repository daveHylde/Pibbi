# Spec #552 (lone ticket)

- Issue: https://github.com/daveHylde/Pibbi/issues/552
- Worktree: /home/david/repos/Pibbi.spec-552-coverage-same-as-ci
- Report to: herr-nilsson-pibbi, as spec552-owner
- Cause: Go 1.24 (CI) starts a cover block at the opening `{`, Go 1.27 (this machine) at the first statement, so only CI judges the opening line and leading comment lines.
- Next: read the diff (`git diff origin/main...HEAD`), merge origin/main if it moved, run verify_gate on this worktree (no heavy placeholder slot: instruction i731083), then delete this file, wait for CI, ready gate on PR #632.
- Local check: green on f08249c. Draft PR CI: running, read it first.
- Toolchain differences left as is: closing `}` of an empty body, `case x:` in an unrun case, `}` after a trailing comment (only Go 1.24 counts them). Decide whether they belong here.

## State

- Done: #552 (merged here)
