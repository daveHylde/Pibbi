# Spec #573: session temp folders, cleaner, runaway stop

- Spec: https://github.com/daveHylde/Pibbi/issues/573 (tickets #574-#577)
- Integration worktree: `/home/david/repos/Pibbi.spec-573-session-temp-folders`, branch `spec/573-session-temp-folders`
- Order: #574 → #575 and #577 in parallel → #576 (dotfiles `main`, falls back to `tmp-sweep` until the installed Pibbi has the cleaner)
- After the merge and herr-nilsson's install: #576's dry run read-through, then its first real run

## State

- Done: #574
- In progress: #575 (worktree `../Pibbi.575-temp-cleaner`)
- In progress: #577 (worktree `../Pibbi.577-runaway-command`)
- Blocked: #576 (by #575)

## Open decisions

None.

## Paused 23 December 2026, about 13:59 (instruction i731193: reboot)

Both ticket subagents were cut off by the 5-hour usage limit (resets 16:00) and gave no report. Their work is on their local branches, last commit `wip:` where something was uncommitted; treat it as untested.

- #575 subagent: building the `tmp-clean` command in `tingfinn/internal/dash`.
- #577 subagent: building the always-on `/tmp` line, the mail and the runaway stop.

Not pushed: everything on this branch after the remote tip (`git log origin/spec/573-session-temp-folders..`), so #574, the merge of main and the owner-record reader; and both ticket branches. No draft PR exists yet.

Start again only when herr-nilsson mails after the reboot AND the usage limit has reset. No push, `gh` or login before he says the machine is repaired (q731147).

## Next step

0. Claim the inbox (`spec573-owner`), read the standing orders. Fresh `Implementer` per ticket in the existing worktrees, from their commits; ticket texts are in `tickets/` here. Safety for both: tests use made-up roots under `t.TempDir()` only, never the real `/tmp`, `~/.cache` or `/run/user`, and signal only processes they started.
1. Push, open the draft PR (Closes #573, #574, #575, #577; #576 is closed by hand). Land #575 and #577 as one commit each.
2. #576 in dotfiles, then `verify_gate`, CI and the ready gate.

Instruction i731085: never hold a heavy slot with a placeholder; run `verify_gate` without a slot.

Instruction i731125: no local full check outside `verify_gate`, subagents included; a ticket runs its targeted test files only.

## Settled

- #575: a process whose `TMPDIR` lies in a session folder counts as using it (a detached merge train outlives its session).

## For the final report

- `bunx` and similar caches under the temp directory are now downloaded once per session.
- #658 filed: `restart.test.ts` flake, on `main` too.
- Nx's daemon sockets stay in `/tmp/.nx`.
