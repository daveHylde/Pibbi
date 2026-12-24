# Spec 620: slim-sync repeats its full fix and test run

Lone ticket: https://github.com/daveHylde/Pibbi/issues/620 (scope comment included). Draft PR: #708.
Integration worktree `/home/david/repos/Pibbi.spec-620-slim-sync-repeats`; ticket worktree `/home/david/repos/Pibbi.620-slim-sync-repeats` (merged, not removed yet).
Told to finish it through the ready gate (i731548). Install nothing; leave the user unit `slim-sync-hold` alone.

## State

- In review: #620 (merged here; the five findings of verify_gate round 1 are fixed, second round not run)

## Next step

After 05:15 on 24 Dec (i731616, i731641: Jobbi's gate has the machine until then): merge `origin/main` if it touched our
files, delete this file, `verify_gate`, push, update the PR body (exit 2 on a held lock, 30-minute limit, no cooldown for
a copy that never ran), mark ready, CI, ready gate.

## Open decisions

None.
