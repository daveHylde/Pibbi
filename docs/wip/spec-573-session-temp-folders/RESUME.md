# Spec #573: session temp folders, cleaner, runaway stop

- Spec: https://github.com/daveHylde/Pibbi/issues/573 (tickets #574-#577)
- Integration worktree: `/home/david/repos/Pibbi.spec-573-session-temp-folders`, branch `spec/573-session-temp-folders`
- Order: #574 → #575 and #577 in parallel → #576 (dotfiles `main`, falls back to `tmp-sweep` until the installed Pibbi has the cleaner)
- After the merge and herr-nilsson's install: #576's dry run read-through, then its first real run

## State

- In progress: #574 (built, branch `574-session-temp-folder` at `da2b044`, not merged; full check not completed)
- Blocked: #575, #577 (by #574)
- Blocked: #576 (by #575)

## Open decisions

None.

## Next step

1. Fresh `Implementer` in `../Pibbi.574-session-temp-folder`: `restart.test.ts` "a quit request left behind never quits" failed once in the full run (ENOENT on `answer.json`, 34-character `TMPDIR`): load or path length is unknown, find out. Targeted test files only, Go included.
2. Land #574, open the draft PR.
3. #575 and #577 in parallel. Contract: `docs/session-temp-folders.md`.

Instruction i731085: never hold a heavy slot with a placeholder; run `verify_gate` without a slot.

Instruction i731125: no local full check outside `verify_gate`, subagents included; a ticket runs its targeted test files only.

## Settled

- #575: a process whose `TMPDIR` lies in a session folder counts as using it (a detached merge train outlives its session).

## For the final report

- `bunx` and similar caches under the temp directory are now downloaded once per session.
