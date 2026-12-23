# Spec #549 (lone ticket): the verify gate's check goes through `heavy`

https://github.com/daveHylde/Pibbi/issues/549
Integration worktree: `/home/david/repos/Pibbi.spec-549-gate-check-through-heavy`, branch `spec/549-gate-check-through-heavy`.
Ticket worktree: `/home/david/repos/Pibbi.549-check-through-heavy`, branch `549-check-through-heavy`.

## State

- In progress: #549 (implementer started)

## Design

- In the gate, not in `check`: only the gate can start the cap when the slot is granted.
- `heavy` on PATH → the check runs as `heavy bash -c <signal start, then the check>`; without it as before.
- Default cap 10 → 20 min (David via herr-nilsson; timings in the ticket comment, repeat them in `done:`). Reviewers' budget unchanged.
- `execGroup` gets an option: the timeout starts when the command signals its start on fd 3. No cap on the wait.

## Next

Merge the ticket, draft PR (Closes #549), `verify_gate`, CI, ready gate. In the `done:` mail: the standing orders'
"hold one heavy slot while verify_gate runs" rule must go once this is installed; it would then use two slots, or deadlock.
