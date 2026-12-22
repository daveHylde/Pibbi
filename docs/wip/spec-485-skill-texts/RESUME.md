# Spec #485: skill texts

- Spec: https://github.com/daveHylde/Pibbi/issues/485
- Integration branch `spec/485-skill-texts`, worktree `/home/david/repos/Pibbi.spec-485-skill-texts`
- Scope (herr-nilsson, 22 December 2026): build #343 and #358 only. #293 waits for David to say which rules move. The PR closes #343 and #358, never #293 or #485.
- Owner: herdr agent `spec485-owner`, reports to `herr-nilsson-pibbi`. Standing orders: `~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md`.

## Hard limit

Until herr-nilsson lifts it: no `pi update` or Pibbi install on this machine, and no restart of any other session, also not after the PR merges. A Jobbi session holds a production key only in memory. Merging is fine.

## State

- In progress: #343 (branch `343-skill-paths`, worktree `/home/david/repos/Pibbi.343-skill-paths`, tests and text committed, not merged, check red, fix round running)
- Todo: #358 (after #343, both touch THIRD-PARTY.md)

## Decisions

- #343: patch every shipped skill that names the Skill tool, not only `grill-with-docs`; a test keeps the phrase out, so re-vendoring cannot bring it back.
- #358: the text goes in ADR-FORMAT.md. Pibbi has no `docs/adr`, so it gets no check of its own; ADR-FORMAT tells repos that have one to add it.

## #343's three failing tests

Resumed on 22 December 2026, evening: night run, David away, questions go to herr-nilsson-pibbi as `decide:`, no cards.

1. "no Pibbi-owned file names Claude": probably `claude-handoff` in THIRD-PARTY.md (a guess, not verified).
2. The wizard-patch test expects the old `git checkout` line; it must accept the `patched` array.
3. Role check: `designer` ships `grill-with-docs` but not `domain-modeling`, which it names.

Decided: `designer` ships `domain-modeling`, since its `grill-with-docs` cannot work without it (roles/designer.md and README's role table).

## Next

A fresh Implementer fixes the three failures, then merge #343, open the draft PR (closes #343 and #358 only), build #358, then verify_gate, CI, ready gate.
