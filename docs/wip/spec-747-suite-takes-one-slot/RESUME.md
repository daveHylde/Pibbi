# Spec #747: the whole suite takes one heavy slot

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/747
- Worktree: `~/repos/Pibbi.spec-747-suite-takes-one-slot`; draft PR #777. This note is a local commit, not pushed.
- On hold (instruction i731903, 25 Dec): keep #777 an open draft; no `verify_gate`, no ship, until David says ship for #777. Start no train, dispatcher or tingfinn (spec #779).
- Merge order: after #776 (spec #766), decided q731892.
- Next step, once David says ship and #776 is on main: merge `origin/main` in (known conflict: the Checks bullet of AGENTS.md, keep both sides), delete this note, push, start ci-watch, on green mail herr-nilsson-pibbi the head for the turn, then `verify_gate`, `forge pr ready 777`, then ship as the instructions then in force say (the merge train is stopped).
- After the merge: remove this worktree, delete local branch `747-suite-takes-one-slot`.
- Open decisions: none
- Last local check: typecheck and touched test files green, d427490
- Draft PR's CI: green, d427490

## State

- Merged to the integration branch: #747
