# RESUME: spec #614, one full check last

Spec: https://github.com/daveHylde/Pibbi/issues/614
Worktree: `/home/david/repos/Pibbi.spec-614-one-full-check-last`, branch `spec/614-one-full-check-last`.

## State

- In progress: #615 (implementer started, worktree `/home/david/repos/Pibbi.615-targeted-check-then-full`)
- Not started: #616, #617, #618 (blocked by #615)
- Not started: #619 (blocked by #615, #616, #617)

## Decisions

- q731073 (herr-nilsson): #615 builds on #523's branch, merged in here. No ready gate for PR #631 before #523 is on `main` and `main` is merged in.
- #549 compared: it changes how the check command is run (`heavy`), not when. No work redone; whoever lands second merges.

## Next

Merge #615, then #616, #617 and #618, then #619, `verify_gate`, CI, ready gate.
