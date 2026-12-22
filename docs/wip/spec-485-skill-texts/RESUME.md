# Spec #485: skill texts

- Spec: https://github.com/daveHylde/Pibbi/issues/485
- Integration branch `spec/485-skill-texts`, worktree `/home/david/repos/Pibbi.spec-485-skill-texts`
- Scope (herr-nilsson, 22 December 2026): build #343 and #358 only. #293 waits for David to say which rules move. The PR closes #343 and #358, never #293 or #485.
- Owner: herdr agent `spec485-owner`, reports to `herr-nilsson-pibbi`. Standing orders: `~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md`.

## State

- In progress: #343 (branch `343-skill-paths`)
- Todo: #358 (after #343, both touch THIRD-PARTY.md)

## Decisions

- #343: patch every shipped skill that names the Skill tool, not only `grill-with-docs`; a test keeps the phrase out, so re-vendoring cannot bring it back.
- #358: the text goes in ADR-FORMAT.md. Pibbi has no `docs/adr`, so it gets no check of its own; ADR-FORMAT tells repos that have one to add it.

## Next

Merge #343, open the draft PR, build #358, then verify_gate, CI, ready gate.
