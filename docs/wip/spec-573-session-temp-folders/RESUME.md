# Spec #573: session temp folders, cleaner, runaway stop

- Spec: https://github.com/daveHylde/Pibbi/issues/573 (tickets #574-#577)
- Integration worktree: `/home/david/repos/Pibbi.spec-573-session-temp-folders`, branch `spec/573-session-temp-folders`
- Order: #574 → #575 and #577 in parallel → #576 (dotfiles `main`, falls back to `tmp-sweep` until the installed Pibbi has the cleaner)
- After the merge and herr-nilsson's install: #576's dry run read-through, then its first real run

## State

- Done: #574
- Done: #575
- In progress: #577 (worktree `../Pibbi.577-runaway-command`; closing the gaps below)
- In progress: #576 (timer live in dotfiles, still on the old rule until Pibbi is installed; left: read the dry run before the merge, `~/.cache/573-dry/list.txt`, and the first real run after the install)

## Stopped 24 December 2026, 02:03 (usage limit, resets 03:40)

- **Blocks the merge:** the dry run listed `/tmp/.X0-lock`, the lock of David's running desktop. The red test is committed on this branch (`TestTmpCleanKeepsWhatAProcessUses`); the fix is to read `*lock` files as pid files in `tmpclean_linux.go`, and to say so in `tingfinn/README.md`. Then read a new dry run.
- #577: gaps fixed on its branch up to `f3434ad`, the last commit is unrun; left: its Go tests, the walk through the criteria, the search of the docs.
- Instruction i731597: no L, XL or XXL heavy job and no `verify_gate` between 03:15 and 04:30, none put in line after 02:55.

## Open decisions

None.

## Resumed 24 December 2026

`origin/main` is merged in; a fresh `Implementer` works in each ticket worktree. The gaps they close, from the stop on 23 December:

Start nothing until herr-nilsson mails. No subagent or job is running. All three branches are pushed; draft PR #679 is open.

The finishing subagents were stopped while reading and changed nothing. The gaps come from reading the code, not from a failing test: confirm each with a red test first.

#575, last commit `a645eb4`, no test run since the reboot:

- An owner record that exists but cannot be read counts as "no record", so a running session's folder could go. Must mean keep.
- The owner record is read before the folder is walked: a session resumed during the walk can lose its folder. Read it after.
- `startedAt` returns "" for an unreadable `stat`, which reads as "ended". Must mean keep.
- Not looked at: the call site of `cleanTmpCmd` on the board, the CHANGELOG, the "every 10 minutes" claim (the timer is in dotfiles, #576).
- Open files of other users' and protected processes cannot be seen; only their command lines, sockets and mounts are checked (README says so). Weigh against "whatever cannot be checked is kept".

#577, last commit `cc35e5b`, targeted Go tests (`Runaway|TmpFull|Tmp|...` in `internal/dash`) and `go vet` pass:

- A quiet command can be stopped when nobody is seen writing (folder fallback), or when it holds a small growing file while unseen writes fill the space. Unclear must stop nothing.
- `grow` and `holdersOf` can follow a reused process number; `stop` does not recheck the session's start time or whether the writer is protected.
- No mail to herr-nilsson when ownership turns unclear after a warning; a "not clear" mail for a folder can repeat after a board restart.
- `usedBytes`/`usedFiles` seem to count quota use twice; the real-process test fakes disk growth apart from what it writes.
- Not finished: the walk through the criteria, and the search of herr-nilsson's instructions and docs for old claims.

Neither branch has the latest integration tip merged in.

## Next step

0. Claim the inbox (`spec573-owner`), read the standing orders. Fresh `Implementer` per ticket in the existing worktrees, from their commits; ticket texts are in `tickets/` here. Safety for both: tests use made-up roots under `t.TempDir()` only, never the real `/tmp`, `~/.cache` or `/run/user`, and signal only processes they started.
1. Draft PR is open. Land #575 and #577 as one commit each.
2. #576 in dotfiles, then `verify_gate`, CI and the ready gate.

Instruction i731085: never hold a heavy slot with a placeholder; run `verify_gate` without a slot.

Instruction i731125: no local full check outside `verify_gate`, subagents included; a ticket runs its targeted test files only.

## Settled

- #575: a process whose `TMPDIR` lies in a session folder counts as using it (a detached merge train outlives its session).

## For the final report

- `bunx` and similar caches under the temp directory are now downloaded once per session.
- #658 filed: `restart.test.ts` flake, on `main` too.
- Nx's daemon sockets stay in `/tmp/.nx`.
