# Resume: spec #579, tingfinn shows everything on the Priority board

- Spec: https://github.com/daveHylde/Pibbi/issues/579 (tickets #580 → #581 → #582 → #583, a chain)
- Worktree: /home/david/repos/Pibbi.spec-579-everything-on-priority-board
- Owner: herdr agent `spec579-owner`, reports to `herr-nilsson-pibbi`
- Standing orders: ~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md
- Next step: build the first ticket below that is not done, merge it here, then the next; after #583 `verify_gate`, CI, ready gate
- Changed by David 23 Dec 2026: specs, not tickets, on the board; in the spec and #580-#583, built in #580
- Tickets run only their targeted test files, through `heavy`, never a placeholder; the full check runs once, in `verify_gate` (no slot) before ship, and in CI (i731127)
- Offline copies of the spec and tickets beside this file (GitHub has the original): spec-579.md, ticket-582.md, ticket-583.md
- Resumed 24 Dec 02:33 (i731627): #598 and #599 of #589 wait for this spec. Changelog entries are fragments (`changelog.d/<ticket>-<slug>.md`), never `CHANGELOG.md`
- All tickets landed, and faults seen on live data fixed. i731659: wait for PR #723 (#721, slow CI shard) to merge (user unit spec579-watch-723 mails spec579-owner), then merge main in, delete this folder, and run CI, `verify_gate` and the ready gate once each. The 05:15 window is lifted
- Open decisions: none

## State

- Done: #580
- Done: #581
- Done: #582
- Done: #583
