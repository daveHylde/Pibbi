# Spec #485: skill texts

- Spec: https://github.com/daveHylde/Pibbi/issues/485
- Integration branch `spec/485-skill-texts`, worktree `/home/david/repos/Pibbi.spec-485-skill-texts`
- Scope (herr-nilsson, 22 December 2026): build #343 and #358 only. #293 waits for David to say which rules move. The PR closes #343 and #358, never #293 or #485.
- Owner: herdr agent `spec485-owner`, reports to `herr-nilsson-pibbi`. Standing orders: `~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md`.

## State

- In progress: #343 (paused; branch `343-skill-paths`, worktree `/home/david/repos/Pibbi.343-skill-paths`, tests and text committed, not merged, check red)
- Todo: #358 (after #343, both touch THIRD-PARTY.md)

## Decisions

- #343: patch every shipped skill that names the Skill tool, not only `grill-with-docs`; a test keeps the phrase out, so re-vendoring cannot bring it back.
- #358: the text goes in ADR-FORMAT.md. Pibbi has no `docs/adr`, so it gets no check of its own; ADR-FORMAT tells repos that have one to add it.

## Stopped here

Paused on 22 December 2026 by herr-nilsson (David: high priority first). Start nothing and merge nothing until herr-nilsson mails "resume".

#343, as its subagent reported: `typecheck` passed; `check:diff` failed on three tests, so diff-coverage and changelog-verified have not run.

1. "no Pibbi-owned file names Claude": probably `claude-handoff` in THIRD-PARTY.md (a guess, not verified).
2. The wizard-patch test expects the old `git checkout` line; it must accept the `patched` array.
3. Role check: `designer` ships `grill-with-docs` but not `domain-modeling`, which it names.

## Open decisions

- The role gap: add `domain-modeling` to `roles/designer.md` and README's role table? In a trial, reverted, that made `test/skill-refs.test.ts` pass. Not decided.

## Next

After "resume": read the standing orders again, a fresh Implementer fixes the three failures, merge #343, open the draft PR (closes #343 and #358 only), build #358, then verify_gate, CI, ready gate.
