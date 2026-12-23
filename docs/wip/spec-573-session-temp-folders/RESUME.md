# Spec #573: session temp folders, cleaner, runaway stop

- Spec: https://github.com/daveHylde/Pibbi/issues/573 (tickets #574-#577)
- Integration worktree: `/home/david/repos/Pibbi.spec-573-session-temp-folders`, branch `spec/573-session-temp-folders`
- Order: #574 → #575 and #577 in parallel → #576 (dotfiles `main`, falls back to `tmp-sweep` until the installed Pibbi has the cleaner)
- After the merge and herr-nilsson's install: #576's dry run read-through, then its first real run

## State

- In progress: #574 (worktree `../Pibbi.574-session-temp-folder`, built, in its full check)
- Blocked: #575, #577 (by #574)
- Blocked: #576 (by #575)

## Open decisions

None.

## Next step

1. Land #574 when its implementer reports, open the draft PR.
2. Instruction i731095: with no subagent or background job running, mail herr-nilsson-pibbi `progress: ready to restart` and end the turn; he restarts this session.
3. After the restart: claim the inbox (`spec573-owner`), then start #575 and #577 in parallel.

Instruction i731085: never hold a heavy slot with a placeholder; run `verify_gate` without a slot.
