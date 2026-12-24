# Resume: #568, withdraw an instruction

- Ticket (also the spec): https://github.com/daveHylde/Pibbi/issues/568
- Integration: `spec/568-withdraw-instructions`, worktree `~/repos/Pibbi.spec-568-withdraw-instructions`. No PR yet.
- Ticket branch: `568-withdraw-instructions`, worktree `~/repos/Pibbi.568-withdraw-instructions`.
- Resumed 24 Dec 02:30 (dispatcher). Standing order: no verify_gate or L+ heavy job started 02:55-05:15.

## State

- In progress: #568 (Implementer building on the ticket branch)

## Next

A fresh `Implementer` on the ticket branch, then merge it here, draft PR, one `verify_gate`, ready gate.

1. `skills/pibbi/herr-nilsson/mail.sh`: take `i<n>` as well as `q<n>` in `nilssons`, `kinds_only`, `check_withdrawn`,
   `without` and `withdraw`; refusal texts that fit both; header comment. Only the sender withdraws an instruction.
2. A mail resending `instruction i<n>: …` goes into `passed` (else original read + resend unread counts as never seen and
   nothing is sent), and is refused once i<n> is withdrawn. The implementer reports that the kinds rule already refuses
   such a resend from herr-nilsson to a session; not checked.
3. `extensions/nilsson-inbox.ts` stays q-only for cards and wizards; an `i` withdrawal arrives as ordinary mail
   (`urgent:` reaches a working session). `tingfinn/internal/sessions/questions.go`: reported to need no change.
4. Docs: `mail.md`, `SKILL.md`, `work.md`, `orders.md`, `dispatch.sh`, `takeover.sh`, `prompts/implement-spec.md`, `README.md`,
   `GLOSSARY.md`, CHANGELOG; `test/prompts.test.ts` pins some. The receiver's rule: a withdrawn instruction no longer
   applies; do not start it, stop it if under way, `progress:` mail if part is done; what it replaced does not come back.

## Tests

`mail-ids`: 25 pass, 6 fail (expected). `nilsson-inbox`: no result, cut off at 120 s; run it again. Typecheck not run.

## Open decisions

None.
