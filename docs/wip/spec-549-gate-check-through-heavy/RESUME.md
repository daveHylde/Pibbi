# Spec #549 (lone ticket): the verify gate's check goes through `heavy`

https://github.com/daveHylde/Pibbi/issues/549, PR https://github.com/daveHylde/Pibbi/pull/648 (draft)
Integration worktree: `/home/david/repos/Pibbi.spec-549-gate-check-through-heavy`.

## State

- Merged: #549 (not verified: gate round 1 was killed at the installed gate's 10-minute cap; no reviewer has run)

## Next

1. `verify_gate` again (no placeholder slot: i731082). Killed again at 10 minutes → mail herr-nilsson `decide:`: full check through `heavy` plus reviewers by hand.
2. Drop this file, mark the PR ready, `ci-watch.sh`, reread the standing orders, ready gate.
3. `done:` mail: the timings in the ticket comment; the order on running `verify_gate` without a slot ends once this is installed.
