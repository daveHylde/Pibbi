# Spec 551 (lone ticket): https://github.com/daveHylde/Pibbi/issues/551

Worktree: ~/repos/Pibbi.spec-551-drain-called-off; ticket branch `551-drain-called-off` in ~/repos/Pibbi.551-drain-called-off.

Design: neither restart.sh's refresh nor extensions/drain.ts replaces the mark by rename; both write in place, never creating it.

## State
- Paused: #551 (instruction i731719, 24 Dec: urgent work only). Failing tests committed on the ticket branch (92614d0); left: the in-place write in restart.sh and drain.ts, "called off" for both refresh callers, changelog fragment, comments and docs, tests, typecheck

Next, only after herr-nilsson-pibbi mails to go on: finish the ticket, merge the ticket branch, draft PR (`- [x] #551`, Closes #551), verify_gate, delete this file, CI, ready gate. Owner: spec551-owner.

Last local check: none. Draft PR CI: none.
verify_gate: only on the turn herr-nilsson-pibbi mails (standing order 24 Dec).
