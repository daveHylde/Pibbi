# Resume: spec #579, tingfinn shows everything on the Priority board

- Spec: https://github.com/daveHylde/Pibbi/issues/579 (tickets #580 → #581 → #582 → #583, a chain)
- Worktree: /home/david/repos/Pibbi.spec-579-everything-on-priority-board
- Owner: herdr agent `spec579-owner`, reports to `herr-nilsson-pibbi`
- Standing orders: ~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md
- Next step: build the first ticket below that is not done, merge it here, then the next; after #583 `verify_gate`, CI, ready gate
- Changed by David 23 Dec 2026: specs, not tickets, on the board; in the spec and #580-#583, built in #580
- Tickets run only their targeted test files, through `heavy`, never a placeholder; the full check runs once, in `verify_gate` (no slot) before ship, and in CI (i731127)
- 23 Dec 13:42: gh and push are down on this machine (i731160): local commits only until herr-nilsson mails; push this branch then
- #581 is built in /home/david/repos/Pibbi.581-problems-and-rollout-marks; after a reboot, go on from its commits with a fresh `Implementer` (model claude-bridge/claude-sonnet-5-6)
- Open decisions: none

## State

- Done: #580
- In progress: #581
- Not started: #582
- Not started: #583
