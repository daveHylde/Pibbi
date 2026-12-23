# Resume: spec #579, tingfinn shows everything on the Priority board

- Spec: https://github.com/daveHylde/Pibbi/issues/579 (tickets #580 → #581 → #582 → #583, a chain)
- Worktree: /home/david/repos/Pibbi.spec-579-everything-on-priority-board
- Owner: herdr agent `spec579-owner`, reports to `herr-nilsson-pibbi`
- Standing orders: ~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md
- Next step: build the first ticket below that is not done, merge it here, then the next; after #583 `verify_gate`, CI, ready gate
- Changed by David 23 Dec 2026: specs, not tickets, on the board; in the spec and #580-#583, built in #580
- Tickets run only their targeted test files, through `heavy`, never a placeholder; the full check runs once, in `verify_gate` (no slot) before ship, and in CI (i731127)
- 23 Dec 13:42: gh and push are down on this machine (i731160): local commits only until herr-nilsson mails; push this branch then
- Offline copies of the spec and tickets beside this file (GitHub has the original): spec-579.md, ticket-582.md, ticket-583.md
- Still to do online: push, tick #581 in PR #636
- Paused 23 Dec 13:57 for David's reboot at about 13:59 (i731202): start nothing until herr-nilsson mails after it, or David says so
- No subagent runs. The one for #582 hit the 5-hour usage limit (resets 16:00) before it did anything: /home/david/repos/Pibbi.582-blocked-and-pending-icons is clean and has no commits of its own
- Next: merge this branch into #582's, then start a fresh `Implementer` (model claude-bridge/claude-sonnet-5-6) there on ticket-582.md
- Not pushed: every commit here after 3cf29e7, #581 included
- Open decisions: none

## State

- Done: #580
- Done: #581
- In progress: #582 (worktree made, nothing built)
- Not started: #583
