# Resume: spec #579, tingfinn shows everything on the Priority board

- Spec: https://github.com/daveHylde/Pibbi/issues/579 (tickets #580 → #581 → #582 → #583, a chain)
- Worktree: /home/david/repos/Pibbi.spec-579-everything-on-priority-board
- Owner: herdr agent `spec579-owner`, reports to `herr-nilsson-pibbi`
- Standing orders: ~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md
- Next step: build the first ticket below that is not done, merge it here, then the next; after #583 `verify_gate`, CI, ready gate
- Changed by David 23 Dec 2026: specs, not tickets, on the board; in the spec and #580-#583, built in #580
- Tickets run only their targeted test files, through `heavy`, never a placeholder; the full check runs once, in `verify_gate` (no slot) before ship, and in CI (i731127)
- Offline copies of the spec and tickets beside this file (GitHub has the original): spec-579.md, ticket-582.md, ticket-583.md
- STOPPED again 23 Dec by herr-nilsson (i731366: David scales down to #640, #685, #686, #688, #689): start nothing until he says go on. Main is merged in; changelog entries are fragments (`changelog.d/<ticket>-<slug>.md`), never `CHANGELOG.md`
- #582 is in /home/david/repos/Pibbi.582-blocked-and-pending-icons, all committed (6102bc8), no subagent running; branch pushed to origin only as a backup: delete it there when #582 lands. Icons, the order's `blocked` field, `◷` lines, `?` help and first README and CHANGELOG text are built
- Next for #582, by a fresh `Implementer` (model claude-bridge/claude-sonnet-5-6) in its worktree:
  - Two new tests fail on purpose: `TestAPlanNamingItsIssueInItsTextIsOnThatLine` (`#10 …` in `what` with no `issue` lands under No issue) and `TestHelpSaysWhatThePlaceIconsMean` (help must say "the limit on unfinished specs")
  - Planned fix: resolve the leading `#n` on the screen only, in `title`, `hint`, the planned map and No issue, using all of an issue's items (any item's merge or apply wait gives `⊘`); `snapshot` stays unchanged
  - Docs: tingfinn/README.md (blank line before "Blocked and pending"; the `upcoming` schema bullet; `i` wording for a finished wait), `board.md` line 23 ("draws the items as a tree" is `snapshot` only), comments on `boardRows` and `noIssue`
  - Not run yet: `test/work-order.test.ts`, typecheck, `go vet`, added-line coverage. The dash tests passed before the two new ones
  - `TestPriorityBoardSessionCell` passed every run (20 alone, 30 with the board tests, 5 shuffled); probably an old log from before the expectations changed, not flaky
- Then merge #582 here, build #583, `verify_gate`, CI, ready gate
- Open decisions: none

## State

- Done: #580
- Done: #581
- In progress: #582 (stopped, two failing tests to make pass)
- Not started: #583
