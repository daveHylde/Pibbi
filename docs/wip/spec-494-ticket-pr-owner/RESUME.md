# Spec 494: a session's PR for a single ticket gets an owner

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/494 (lone ticket)
- Integration worktree: /home/david/repos/Pibbi.spec-494-ticket-pr-owner, branch spec/494-ticket-pr-owner; ticket branch 494-ticket-pr-owner
- Session: spec494-owner, reports to herr-nilsson-pibbi; standing orders ~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md

## State

- Done: #494 (merged here; full check passed through heavy before the merge of main)

Next: verify_gate under a heavy slot, drop this file, PR ("Closes #494"), CI, ready gate. Open decisions: none.

## Orders from herr-nilsson (2026-12-22)

- #517: the verify gate can pass without reviewing the branch. Before the ready gate, compare what its reviewers were given with `git diff --shortstat origin/main...HEAD`; "no changes" or a smaller diff is not reviewed: start the reviewers by hand on the whole diff and fix what they find.
- Load: outside `heavy`, only the test files changed, one run at a time, `--test-concurrency=2`; full runs only through `heavy`. The implementer (impl-494) has been told.
- verify_gate runs the full tests outside `heavy`: hold one heavy slot while it runs (`heavy sleep 1800 &`, keep the PID, wait until it has the slot, end it after). Skip a repeat round when the full check passed through `heavy` on that commit: CI plus one reviewer on the changes since the last review is enough.
