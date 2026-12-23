# Spec 559 (owner spec559-owner)

Spec: #559. Worktree: ~/repos/Pibbi.spec-559-wizard-asks-only-user. PR #625, draft; its live body stays closing #566 (q731247).
Order (i731547): main in, fixes, one complete review, fixes, green CI on the final head, then ready and the gate.

## State

- Done: #560, #561, #621, #562, #563 (merged here); main merged; the earlier findings fixed
- Done: verify_gate round 1 on b927687 read the whole branch: targeted check passes, 10 findings, strict branch
- In progress: the findings below, none fixed yet; the Implementer was refused because of a session restart

## Findings to fix (none dismissed), in one fresh `Implementer`

Failing test first, own commit. Tests through `heavy`, --test-concurrency=4, only the wizard files and those tied to changed files.

1. browser.ts `run`, `hasBrowserCli`: inherited AGENT_BROWSER_* (CDP, PROVIDER) beat --profile, so the sign-in can open in the user's own Chrome. Strip them, sharing `runDetached`'s code (pi.exec may take no env: then `env -u`).
2. index.ts `openPane`: the launcher must unset other inherited AGENT_BROWSER_* at run time when a profile exists. Test a pane with a profile.
3. browser.ts ~175, AT_ONCE guard: the clock is read after a possibly slow first probe. The first completed probe always counts as "at opening", as does one started within the window.
4. browser.ts ~184-192, headless check with an `address` sign: it opens that address and accepts the first match. Require a match after ~2 s and no visible password field, else "did not survive" (user's card). Say in the descriptions and the skill that a text sign is surer. Tests: script redirect, login form at the same address.
5. ask.ts:70: irreversible and applies to prod shows both lines, with the target. Fix the title at test/wizard.test.ts ~1448.
6. index.ts ~813: entries of `more` need a non-blank name and sink.
7. Tests: several secrets partly stored (second refused, failing sink, interrupted; step.sh ~127, ~195); never reports a missing one as stored.
8. Tests for the card guards in plan.ts ~199-215: sentences, intro, clicks (too many, blank, missing), url not http(s).
9. Test for `abandoned`'s fallback without a start time (index.ts ~298): live pid keeps the profile, gone pid loses it.

Correct every doc, comment and changelog.d line these make untrue.

## Next

Implementer on the findings; delete this directory; verify_gate again (reviews the fixes, then the full check); rewrite the PR body's Review section and post the gate's report on the PR; PR ready; CI green on the final head; read the standing orders; ready gate.
In the done: mail: the unbuilt part of #566 (a user's step set running, wizard_run never called, turn ended in plain text).
