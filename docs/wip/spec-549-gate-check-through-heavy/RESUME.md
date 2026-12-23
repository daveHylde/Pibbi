# Spec #549 (lone ticket): the verify gate's check goes through `heavy`

https://github.com/daveHylde/Pibbi/issues/549
Integration worktree: `/home/david/repos/Pibbi.spec-549-gate-check-through-heavy`, branch `spec/549-gate-check-through-heavy`.
Ticket worktree: `/home/david/repos/Pibbi.549-check-through-heavy`, branch `549-check-through-heavy`.

## State

- Merged: #549 (next: verify_gate)

## Design

- In the gate, not in `check`: only the gate can start the cap when the slot is granted.
- `heavy` on PATH → the check runs as `heavy bash -c <signal start, then the check>`; without it as before.
- Default cap 10 → 20 min (David via herr-nilsson; timings in the ticket comment, repeat them in `done:`). Reviewers' budget unchanged.
- `execGroup` gets an option: the timeout starts when the command signals its start on fd 3. No cap on the wait.

## Next

Draft PR (Closes #549), `verify_gate` (no placeholder slot: i731082), delete this file, CI, ready gate. `done:` mail: timings, and that the heavy-slot order (until #549 installed) ends.
