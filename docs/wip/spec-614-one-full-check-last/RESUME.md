# RESUME: spec #614, one full check last

Spec: https://github.com/daveHylde/Pibbi/issues/614
Worktree: `/home/david/repos/Pibbi.spec-614-one-full-check-last`, branch `spec/614-one-full-check-last`.

## State

- Done: #615 (squashed here, local: not pushed, its box in PR #631 not ticked)
- In progress: #616 (worktree `/home/david/repos/Pibbi.616-strict-group`; also: a targeted check that rewrites files must not end in go ahead)
- In progress: #617 (worktree `/home/david/repos/Pibbi.617-open-pr-targeted-only`)
- In progress: #618 (worktree `/home/david/repos/Pibbi.618-pibbi-targeted-check`)
- Not started: #619 (blocked by #616, #617)

## Decisions

- q731073 (herr-nilsson): #615 builds on #523's branch, merged in here. No ready gate for PR #631 before #523 is on `main` and `main` is merged in.
- #549 compared: it changes how the check command is run (`heavy`), not when. No work redone; whoever lands second merges.
- i731129 (herr-nilsson): no local full check outside `verify_gate`; a ticket runs its targeted test files only.
- #616 and #617 both hook into `planCheck` in `extensions/verify-gate/index.ts`.
- q731149 (herr-nilsson): the machine's login sockets are gone and a reboot is likely. No `gh`, push or login until he mails that it is repaired; local work goes on. Then: push, tick the merged tickets in PR #631.
- Copies of the spec, tickets and implementer rules: `~/.local/state/spec614/` (outside `/tmp`, survives a reboot; delete at the end). After a reboot the implementers are gone: start new ones from their branches' last commits.

## Next

Merge #616, #617, #618, then #619, `verify_gate`, CI, ready gate (after #523 is on `main`).
