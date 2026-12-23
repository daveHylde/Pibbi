# Spec #573: session temp folders, cleaner, runaway stop

- Spec: https://github.com/daveHylde/Pibbi/issues/573 (tickets #574-#577)
- Integration worktree: `/home/david/repos/Pibbi.spec-573-session-temp-folders`, branch `spec/573-session-temp-folders`
- Order: #574 → #575 and #577 in parallel → #576 (dotfiles `main`, falls back to `tmp-sweep` until the installed Pibbi has the cleaner)
- After the merge and herr-nilsson's install: #576's dry run read-through, then its first real run

## State

- Not started: #574 (footprint comparison running)
- Blocked: #575, #577 (by #574)
- Blocked: #576 (by #575)

## Open decisions

None.
