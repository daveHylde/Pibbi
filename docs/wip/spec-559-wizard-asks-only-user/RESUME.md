# Spec 559: a wizard asks only for what only the user can do

- Spec: https://github.com/daveHylde/Pibbi/issues/559
- Worktree: `/home/david/repos/Pibbi.spec-559-wizard-asks-only-user`, branch `spec/559-wizard-asks-only-user`
- Owner session: `spec559-owner`, reports to `herr-nilsson-pibbi`
- Draft PR: #625 (tick a ticket's line there when it merges)
- Order: #562, then #563, then one `verify_gate`
- Next: resume #562 with a fresh `Implementer` in its worktree, from its two commits (tests, then unfinished card code). Its builder was stopped for a restart with 16 tests failing; card code, limits, skill text, README and CHANGELOG are to be finished. Then merge it here and start #563
- Before the final review: merge `origin/main`. Run `verify_gate` without holding a heavy slot (standing order)
- Open decisions: none

## Decided, for the builder of #562

- A run that ends failed because the change differs from the one shown (#621): the changed one goes in a fix step, whose own `intro` names the difference. The original step then only needs its verify, no second apply. No editing of a step that has run. The skill says so.
- "Default browser" is `xdg-open` (`open` on macOS), started without a shell, http/https only; tests fake it.
- Every test run goes through `heavy` with `--test-concurrency=4`; the line can take 20 minutes. No real windows or panes, no focus moves.

## State

- Merged: #560
- Merged: #561
- Merged: #621
- In progress: #562 (worktree `/home/david/repos/Pibbi.562-short-cards`)
- Waiting: #563 (after #562)
