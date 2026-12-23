# RESUME: spec #614, one full check last

Spec: https://github.com/daveHylde/Pibbi/issues/614
Worktree: `/home/david/repos/Pibbi.spec-614-one-full-check-last`, branch `spec/614-one-full-check-last`.

## State

- In progress: #615 (code and tests committed at d2f4cc2, texts being written, worktree `/home/david/repos/Pibbi.615-targeted-check-then-full`)
- Not started: #616, #617, #618 (blocked by #615)
- Not started: #619 (blocked by #615, #616, #617)

## Decisions

- q731073 (herr-nilsson): #615 builds on #523's branch, merged in here. No ready gate for PR #631 before #523 is on `main` and `main` is merged in.
- #549 compared: it changes how the check command is run (`heavy`), not when. No work redone; whoever lands second merges.
- i731129 (herr-nilsson): no local full check outside `verify_gate`; a ticket runs its targeted test files only.
- #616 and #617 both hook into `planCheck` in `extensions/verify-gate/index.ts`.

## Next

Merge #615, then #616, #617 and #618, then #619, `verify_gate`, CI, ready gate.
