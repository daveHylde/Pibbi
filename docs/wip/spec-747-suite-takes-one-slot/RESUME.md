# Spec #747: the whole suite takes one heavy slot

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/747
- Integration worktree: `~/repos/Pibbi.spec-747-suite-takes-one-slot`
- Ticket worktree: `~/repos/Pibbi.747-suite-takes-one-slot`, branch `747-suite-takes-one-slot`
- Design: `scripts/own-tmp.ts` refuses to run outside a slot where `heavy` is on PATH and `CI` is unset
- Next step: merge the ticket branch, open the draft PR, merge `origin/main`, delete this note, `verify_gate` on its turn
- Open decisions: none
- Last local check: none
- Draft PR's CI: none

## State

- In progress: #747 (building)
