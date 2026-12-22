# Spec 490: closing issues matched in their own repo

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/490
- Integration worktree: `/home/david/repos/Pibbi.spec-490-closing-issue-repo`
- Owner: `spec490-owner`, reports to `herr-nilsson-pibbi`; standing orders `/home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md`
- Next: merge `490-verify-issue-repo`, draft PR (`Closes #490`), `verify_gate`, CI, ready gate
- Open decisions: none
- Order (herr-nilsson): the verify gate can pass without reviewing (#517). Before the ready gate, compare what its reviewers got with `git diff --shortstat origin/main...HEAD`; "no changes" or a smaller diff: start the reviewers by hand on the whole diff and fix their findings
- Order: every test run, a single file too, goes through `heavy`, one at a time, `--test-concurrency=4`; only typecheck and lint run bare
- Paused by herr-nilsson (machine overload): start nothing until its `resume:` mail

## State

- In progress: #490 (built and checked on `490-verify-issue-repo`, not merged yet)
