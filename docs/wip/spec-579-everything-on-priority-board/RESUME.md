# Resume: spec #579, tingfinn shows everything on the Priority board

- Spec: https://github.com/daveHylde/Pibbi/issues/579 (tickets #580 → #581 → #582 → #583, a chain)
- Worktree: /home/david/repos/Pibbi.spec-579-everything-on-priority-board
- Owner: herdr agent `spec579-owner`, reports to `herr-nilsson-pibbi`
- Standing orders: ~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md
- Next step: build the first ticket below that is not done, merge it here, then the next; after #583 `verify_gate`, CI, ready gate
- Changed by David 23 Dec 2026: specs, not tickets, on the board; in the spec and #580-#583, built in #580
- Tickets run only their targeted test files, through `heavy`, never a placeholder; the full check runs once, in `verify_gate` (no slot) before ship, and in CI (i731127)
- Offline copies of the spec and tickets beside this file (GitHub has the original): spec-579.md, ticket-582.md, ticket-583.md
- Resumed 23 Dec 16:12: approved by David in the standing orders. Changelog entries are fragments now (`changelog.d/<ticket>-<slug>.md`)
- #582 is in /home/david/repos/Pibbi.582-blocked-and-pending-icons, all committed, no subagent running; branch pushed to origin only as a backup: delete it there when #582 lands. Icons, the order's `blocked` field, `◷` lines, `?` help and first README and CHANGELOG text are built
- Next for #582, by a fresh `Implementer` (model claude-bridge/claude-sonnet-5-6): check every criterion one by one; check README, CHANGELOG, code comments and herr-nilsson's sentences about the place; test an upcoming item moved to `waiting`; settle `TestPriorityBoardSessionCell` (failed in the first agent's last run, the dash package passed in the second's); then typecheck, vet, gofmt, cover profile, `test/work-order.test.ts` and the dash tests on the final commit
- Then merge #582 here, build #583, `verify_gate`, CI, ready gate
- Open decisions: none

## State

- Done: #580
- Done: #581
- In progress: #582 (built, being checked)
- Not started: #583
