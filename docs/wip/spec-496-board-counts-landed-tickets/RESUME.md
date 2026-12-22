# Lone ticket #496: the board counts landed tickets

- Ticket (also the spec): https://github.com/daveHylde/Pibbi/issues/496
- Worktree: `~/repos/Pibbi.spec-496-board-counts-landed-tickets`, branch `spec/496-board-counts-landed-tickets`
- Kickoff: `/implement-spec 496 — started by the dispatcher for herr-nilsson-pibbi`; owner `spec496-owner`, reports to `herr-nilsson-pibbi` by `mail.sh`; standing orders in `~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md` (read again before queueing a merge). Review once, with `verify_gate`.

## State

- Landed: #496 (built, check green; verify gate next)

## Design

**What says a ticket landed:** its ticked line (`- [x] #<t> …`) in the body of the spec's open PR (head `spec/<n>-…`).
`spec-branch` ticks it when the ticket lands; #476 (spec #437) and #471 (spec #463) were ticked ticket by ticket. Commits
are not used: a `(#t)` subject also stands on wip notes and part-way fixes. The body costs no extra API call.

1. `tingfinn/internal/gh/gh.go`: `openPRsQuery` also reads `body`; `OpenPR` gets `Landed []int`, the issues on ticked
   task-list lines whose text starts with `#<t>` (`-`/`*`, `[x]`/`[X]`, any indent, CRLF bodies). `- [ ] #t` and
   `- [x] text #t` do not count.
2. `tingfinn/internal/dash/priority.go` `line`: for an issue with sub-issues and an open PR with head `spec/<n>-…`,
   `done` = closed sub-issues + its open sub-issues in that PR's `Landed`. Each ticket counts once (a closed and ticked one
   is already in `Done`), a ticked number that is not its sub-issue never counts, and `done` never exceeds `total`.
3. When `done == total` and that PR is open, its dimmed hint says what is left, before its `upcoming` hint:
   `left: review, CI, merge` while the PR is a draft, has changes requested or open threads; `left: CI, merge` while CI
   has not passed; else `left: merge`.
4. Docs: `tingfinn/README.md` (Priority board: `done/total` and the hint list), the `OpenPR`/`forge.Issue.Done` comments,
   `CHANGELOG.md`. `prompts/implement-spec.md` never says to tick: add it there, as one short sentence (ticked at each
   ticket's merge, as the board's `done` counts it), and extend its test in `test/prompts.test.ts` if it checks the text.

## Next

Ticket built → draft PR (`Closes #496`) → `verify_gate` → delete this directory → CI → ready gate.
