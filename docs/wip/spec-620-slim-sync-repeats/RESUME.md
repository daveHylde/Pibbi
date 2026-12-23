# Spec 620: slim-sync repeats its full fix and test run

Lone ticket: https://github.com/daveHylde/Pibbi/issues/620 (scope comment included). Draft PR: #708.
Integration worktree `/home/david/repos/Pibbi.spec-620-slim-sync-repeats`; ticket worktree `/home/david/repos/Pibbi.620-slim-sync-repeats` (merged, not removed yet).
Told to finish it through the ready gate (i731548). Install nothing; leave the user unit `slim-sync-hold` alone.

## State

- In review: #620 (merged here; verify_gate round 1: targeted check pass, 5 findings open, none fixed)

## Next step

One fresh `Implementer` in this worktree fixes the five findings, failing check committed first. Its dispatch was
refused because Pibbi was updated and this session was about to restart. Then: delete this file, `verify_gate` again,
push, update the PR body (exit code, "Worth knowing"), mark ready, CI, ready gate.

1. `extensions/slim.ts` `autoSync` saves the attempt before the spawn, but a copy that meets the held lock exits at once,
   so a drift set that never ran waits 6 hours. Decided: the script exits 2 on a held lock in every mode, still logging
   `SKIP:`; on exit 2 slim.ts re-reads the attempt file and removes only that set's entry, if it is still its own;
   `/slim-sync` shows exit 2 as "another run is active", not a failure. Keep recording before the spawn. Tests for each.
2. `scripts/slim-sync`: no time limit on the typecheck and tests. `heavy timeout 1800 bash -c …`, without heavy
   `timeout 1800 bash -c …`; the `fail` message names a timeout. Test with fakes.
3. `test/slim-sync.test.ts` about line 138: comment still says "session-start auto-sync"; it is a main session's first prompt.
4. `test/slim-auto-sync.test.ts`: unused `mock` import.
5. `test/slim-auto-sync.test.ts`, subagent tests: assert zero starts through `starts()`, after a short bounded wait.

Then correct the script header, slim.ts comments, README's slim-sync section and `changelog.d/620-slim-sync-repeats.md`.
Tests: single files through `heavy`, `--test-concurrency=4`; no local full suite outside `verify_gate`.

## Open decisions

None.
