# RESUME: spec #103 verify gate redesign

- Spec: https://github.com/daveHylde/Pibbi/issues/103 (tickets #104-#108)
- Integration worktree: ~/repos/Pibbi.spec-103-verify-gate-checks-first-review (branch spec/103-verify-gate-checks-first-review)
- Draft PR: https://github.com/daveHylde/Pibbi/pull/111
- Exploration notes: /tmp/spec103-notes/ (common.md has the DECISIONS section; recreate from this file if /tmp is gone)

## Task graph
- #104 checks first (no blockers)
- #105 sized reviewers, one round (after #104)
- #106 core rule + autoship (after #104)
- #107 prove-it-works, drop Verifier (after #105)
- #108 findings log + /retro (after #105; run after #107, both touch index.ts)

## Done
- #108 merged (findings lines in stats log; prompts/retro.md groups repeats)
- #107 merged (key pibbi.verifyGate.proveItWorks; general-purpose agent runs alongside reviewers; only PASS passes; 15-min timeout)
- #105 merged (size = added+deleted lines over code files; one 10-min reviewer timeout; round spent only when all reviewers report; findings line format `- file:line — text`)
- #106 merged (core rule + autoship; autoship still runs checks itself on hosts without verify_gate)
- #104 merged (checks first; check args passed as "$@", not appended; timed-out check skips reviewers)

## In flight
- All tickets + review fixes merged. verify_gate hit its 2-round cap (e5cac01).

## Next step
- Open: freeing the review round on "not verified" lets a no-check repo be re-reviewed every other round (breaks one-round-per-task) and can loop across repos. Proposed: undo that per-repo unlock, reset `reviewed` when a new task base is taken; keep verify_gate fresh round per US16; make round counters per repo. Then rerun verify_gate, mark PR #111 ready, clean up worktrees 104-108 + 103-review-fixes.

## Decisions
- Key `pibbi.verifyGate.check`; config captured at task start; Pibbi commits `.pi/settings.json` with `bun run typecheck && bun run test`.
- No check configured: reviewers run, result not verified. Check cap 3 rounds, 10 min timeout.
- CombinedReviewer / StandardsReviewer / SpecReviewer. One version: 3.0.0.
