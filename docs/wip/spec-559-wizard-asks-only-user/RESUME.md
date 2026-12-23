# Spec 559: resumed (owner spec559-owner), #523 and #614 are merged

Worktree: ~/repos/Pibbi.spec-559-wizard-asks-only-user, PR #625 (draft).

## State

- Done: #560, #561, #621, #562, #563 (merged here)
- In progress: merge of origin/main and the review findings below (one Implementer)

- All tickets (#560, #561, #621, #562, #563) are merged here; PR #625's body is in `pr-body.md`.
- CI run 51343778449 on 9f9d6c0 was cancelled from the daveHylde account, not failed: CI has not judged this branch yet.
- `verify_gate` was cut off at 10 minutes with no failure; not rerun, by standing order. The one reviewer was stopped before it finished.

## Findings so far

1. High, verified: a false sign-in. `checkSignin` (extensions/wizard/browser.ts) takes an `address` the login page's own address starts with; the wizard then says the user signed in. Refuse an `address` that is a prefix of `url`; also handle a login page reached by redirect.
2. Likely blocking, not run: a `you` step with `applies` for prod and no `signoff` lets a changing command run with no card (`needsSignoff` in plan.ts).
3. Likely blocking, not run: a saved agent step for prod with neither `risky` nor `signoff` runs unasked after a resume.
4. Suspicion: after Later on a `you` step with `applies`, a resume may demand a verify before the card can show again.
5. Low: stale test titles, test/wizard.test.ts:1273 and test/wizard-plan.test.ts:166.

Not concluded by the reviewer: withdrawal, Go with a note, Later, secret leaks, profile removal and races, focus, weak tests, merge resolutions.

## Decided

- 2 and 3: a step that applies to prod counts as one with a sign-off, whoever its actor is.
- 4: Later before anything opened leaves no trace; after a resume a verify that fails does not block the user's card.
- #566 is only partly covered (its own text says so): the PR does not close it.

## Next

Findings fixed; verify_gate, whose reviewers also read the parts not concluded; delete this directory; CI green; ready gate.
