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
| 206 | landed |
| 254 | landed |
| 255 | landed |
| 196 | in flight (t196) |
| 197 | in flight (t197) |
| 209 | landed |
| 198 | in flight (t198, diagnosing) |
| 225 | pending (after 196) |

## Next step

Land 196/197/198 as they finish; dispatch 225 after 196 lands. Draft PR #257. Merger brief /tmp/spec256-merger.md, implementer brief /tmp/spec256-implementer.md.

## Open decisions

- #254 kept npm (bun install doesn't update package-lock.json); recipe re-indents lockfile with tabs after npm install + invariant test.
