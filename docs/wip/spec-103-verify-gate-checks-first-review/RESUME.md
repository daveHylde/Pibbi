# RESUME: spec #103 verify gate redesign

- Spec: https://github.com/daveHylde/Pibbi/issues/103 (tickets #104-#108)
- Integration worktree: ~/repos/Pibbi.spec-103-verify-gate-checks-first-review (branch spec/103-verify-gate-checks-first-review)
- Exploration notes: /tmp/spec103-notes/ (common.md has the DECISIONS section; recreate from this file if /tmp is gone)

## Task graph
- #104 checks first (no blockers)
- #105 sized reviewers, one round (after #104)
- #106 core rule + autoship (after #104)
- #107 prove-it-works, drop Verifier (after #105)
- #108 findings log + /retro (after #105; run after #107, both touch index.ts)

## Done
- (none)

## In flight
- #104

## Next step
- Merge #104, then launch #105 and #106 in parallel.

## Decisions
- Key `pibbi.verifyGate.check`; config captured at task start; Pibbi commits `.pi/settings.json` with `bun run typecheck && bun run test`.
- No check configured: reviewers run, result not verified. Check cap 3 rounds, 10 min timeout.
- CombinedReviewer / StandardsReviewer / SpecReviewer. One version: 3.0.0.
