# RESUME — spec #256 verify-gate, recipe and prelude fixes batch

- Spec: https://github.com/daveHylde/Pibbi/issues/256
- Integration worktree: ~/repos/Pibbi.spec-256-verify-gate-recipe-prelude-fixes (branch `spec/256-verify-gate-recipe-prelude-fixes`)
- Flow: spec-branch skill — each ticket lands as one commit with `Ticket: #<n>` trailer; one draft PR.

## Task graph (decided by orchestrator)

Spec lists a landing order; tickets touching the same files are serialized, others run in parallel:
- verify-gate chain: #206 → #196 → #225 (all edit extensions/verify-gate)
- docs: #254, #255 (independent)
- #209 (prompts/implement.md), #198 (smoke) independent
- #197 (stale-path test, fixes paths across docs) after #254, #255, #209

## Tickets

| # | Status |
|---|---|
| 206 | pending |
| 254 | pending |
| 255 | pending |
| 196 | pending (after 206) |
| 197 | pending (after 254, 255, 209) |
| 209 | pending |
| 198 | pending |
| 225 | pending (after 196) |

## Next step

Dispatch frontier: 206, 254, 255, 209, 198.

## Open decisions

None.
