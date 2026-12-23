# RESUME: spec #614, one full check last

Spec: https://github.com/daveHylde/Pibbi/issues/614
Worktree: `/home/david/repos/Pibbi.spec-614-one-full-check-last`, branch `spec/614-one-full-check-last`.

## State

- Done: #615
- Done: #616, #617 (one commit, they share `planCheck`)
- Done: #618
- Done: #619

## Decisions

- q731073 (herr-nilsson): #615 builds on #523's branch, merged in here. No ready gate for PR #631 before #523 is on `main` and `main` is merged in.
- #549 compared: it changes how the check command is run (`heavy`), not when. No work redone; whoever lands second merges.
- i731296 (herr-nilsson, from David): #523 and #614 first of all; add no automatic retries; one full check at the end; PR #631 merges right after #634.
- i731129 (herr-nilsson): no local full check outside `verify_gate`; a ticket runs its targeted test files only.
- #616 and #617 both hook into `planCheck` in `extensions/verify-gate/index.ts`.
- q731149, i731211 (herr-nilsson): the machine is repaired, `gh` and push work again.
- Copies of the spec, tickets and implementer rules: `~/.local/state/spec614/` (outside `/tmp`, survives a reboot; delete at the end).

## Next

`verify_gate` on the spec branch (all tickets in, docs/wip already deleted), fix findings, push, mark #631 ready, CI. After #634 (#523) is on `main`: merge `main` in (content already here), then the ready gate.
