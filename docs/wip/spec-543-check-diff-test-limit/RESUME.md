# Resume: spec/543-check-diff-test-limit

Lone ticket, its own spec: https://github.com/daveHylde/Pibbi/issues/543
Worktree: /home/david/repos/Pibbi.spec-543-check-diff-test-limit

## State

- In progress: #543 (dispatched, ticket branch 543-check-diff-test-limit)

## Decisions

- `TEST_CONCURRENCY` sets the limit; without it 4 inside a `heavy` slot (`HEAVY_SLOT` set), else no limit. Covers node and Go, `test` and `check:diff`.

## Next

Merge the ticket, verify_gate, draft PR ready, CI, ready gate. Delete this file in the finishing commit.
