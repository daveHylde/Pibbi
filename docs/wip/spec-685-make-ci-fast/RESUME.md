# Resume: spec 685, make CI fast

- Ticket (its own spec): https://github.com/daveHylde/Pibbi/issues/685
- Worktree: `/home/david/repos/Pibbi.spec-685-make-ci-fast`; based on `spec/614-one-full-check-last` (PR #631), merges after it.

## State

- In progress: #685 (part A merged: workflow, shards, coverage merge, docs; part B, slow tests, not started)

## Next

1. Part B: three `Implementer` subagents, each told to read `/tmp/685-brief.md` (copies of it, the two scripts and the CI
   times in `~/.pi/agent/herr-nilsson/spec685/`), worktrees made, nothing written yet. They were refused at 14:10Z because
   the session was about to restart.
   - `Pibbi.685-slow-tests`: rollout, restart, restart-board
   - `Pibbi.685-slow-gate`: verify-gate, dispatch, ci-watch (#640 touches verify-gate tests too: prefer shared helpers)
   - `Pibbi.685-slow-inbox`: nilsson-inbox, implementer, tingfinn (its go test repeats `test:go`: move the vet there),
     retro-check, slot-line, start, agent-slots
2. PR #687 (draft, base `spec/614-one-full-check-last`; goes to main once #631 merged). First split run: 51351914915.
   Check that a superseded run ends `cancelled` although the final job has `if: always()`.
3. Proof runs the ticket asks for (red test per shard and in Go, cancelled shard, workflow_dispatch), before/after table.
   Unsplit CI baseline: run 51349292085, 1812 tests, 11m45.
4. `verify_gate`, delete this file, ready gate.
