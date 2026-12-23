# RESUME: spec #614, one full check last

Spec: https://github.com/daveHylde/Pibbi/issues/614
Worktree: `/home/david/repos/Pibbi.spec-614-one-full-check-last`, branch `spec/614-one-full-check-last`.

## State

- Done: #615
- In progress: #616 (written, tests to be confirmed; worktree `/home/david/repos/Pibbi.616-strict-group`)
- In progress: #617 (written, tests to be confirmed, conflicts with #616; worktree `/home/david/repos/Pibbi.617-open-pr-targeted-only`, one implementer takes both)
- In progress: #618 (written, tests to be confirmed; worktree `/home/david/repos/Pibbi.618-pibbi-targeted-check`)
- Done: #619

## Decisions

- q731073 (herr-nilsson): #615 builds on #523's branch, merged in here. No ready gate for PR #631 before #523 is on `main` and `main` is merged in.
- #549 compared: it changes how the check command is run (`heavy`), not when. No work redone; whoever lands second merges.
- i731296 (herr-nilsson, from David): #523 and #614 first of all; add no automatic retries; one full check at the end; PR #631 merges right after #634.
- i731129 (herr-nilsson): no local full check outside `verify_gate`; a ticket runs its targeted test files only.
- #616 and #617 both hook into `planCheck` in `extensions/verify-gate/index.ts`.
- q731149, i731211 (herr-nilsson): the machine is repaired, `gh` and push work again.
- Copies of the spec, tickets and implementer rules: `~/.local/state/spec614/` (outside `/tmp`, survives a reboot; delete at the end).
- For the fix round: `runCheck` takes the full pass's tree before the wait for a `heavy` slot, so a tree changed during that wait could be recorded as passed. Record only when the tree is still the same after the run.

## Next

Merge #616 with #617, and #618. Then #619, `verify_gate`, CI, ready gate (after #523, PR #634, is on `main` and `main` is merged in; its branch up to dbcef65 is merged here).
