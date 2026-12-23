# Spec #552 (lone ticket)

- Issue: https://github.com/daveHylde/Pibbi/issues/552
- Worktree: /home/david/repos/Pibbi.spec-552-coverage-same-as-ci
- Report to: herr-nilsson-pibbi, as spec552-owner
- Cause: Go 1.24 (CI) starts a cover block at the opening `{`, Go 1.27 (this machine) at the first statement, so only CI judges the opening line and leading comment lines.
- Next: ticket branch 552-coverage-same-as-ci merges here, then verify_gate, then the ready gate.

## State

- In progress: #552 (dispatched)
