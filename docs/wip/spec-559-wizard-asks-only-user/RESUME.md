# Spec 559: paused 23 Dec by herr-nilsson (i731294), until #523 and #614 are merged

Start nothing, no CI, ready gate or merge, until herr-nilsson mails.

- All tickets (#560, #561, #621, #562, #563) are merged here; PR #625 is ready for review; its body is in `pr-body.md`.
- CI run 51343778449 on 9f9d6c0 was cancelled from the daveHylde account, not failed: CI has not judged this branch yet.
- `verify_gate` was cut off at 10 minutes with no failure; not rerun, by standing order. The one reviewer was stopped before it finished.

## Findings so far

1. High, verified: a false sign-in. `checkSignin` (extensions/wizard/browser.ts) takes an `address` the login page's own address starts with; the wizard then says the user signed in. Refuse an `address` that is a prefix of `url`; also handle a login page reached by redirect.
2. Likely blocking, not run: a `you` step with `applies` for prod and no `signoff` lets a changing command run with no card (`needsSignoff` in plan.ts).
3. Likely blocking, not run: a saved agent step for prod with neither `risky` nor `signoff` runs unasked after a resume.
4. Suspicion: after Later on a `you` step with `applies`, a resume may demand a verify before the card can show again.
5. Low: stale test titles, test/wizard.test.ts:1273 and test/wizard-plan.test.ts:166.

Not concluded by the reviewer: withdrawal, Go with a note, Later, secret leaks, profile removal and races, focus, weak tests, merge resolutions.

## Next

Reproduce 2 to 4 with tests; fix all in one `Implementer`; merge `origin/main`; one reviewer on the parts not concluded and the fixes; delete this directory; CI green; ready gate.
