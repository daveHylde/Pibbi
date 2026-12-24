# Spec #573: session temp folders, cleaner, runaway stop

- Spec: https://github.com/daveHylde/Pibbi/issues/573 (tickets #574-#577)
- Integration worktree: `/home/david/repos/Pibbi.spec-573-session-temp-folders`, branch `spec/573-session-temp-folders`
- Order: #574 → #575 and #577 in parallel → #576 (dotfiles `main`, falls back to `tmp-sweep` until the installed Pibbi has the cleaner)
- Deleting stays off until herr-nilsson's yes; then #576's first real run

## State

- Done: #574
- Done: #575
- Done: #577
- In progress: #576 (timer live in dotfiles, on the old rule until `pibbi.tmpClean` is true; left: both machines' dry-run lists in a `decide:`, then the switch and the first real run)

## Notes from 24 December 2026

- #574, #575 and #577 are landed. Fixed after a dry run: a running X server's `/tmp/.X0-lock` was listed for removal.
- Done at 02:27 (135a69f): renamed live sockets are kept (matched by inode, NETLINK_SOCK_DIAG), and `tmp-clean` deletes only with `pibbi.tmpClean: true`.
- **Order i731623 (herr-nilsson), binding:** no timer or tingfinn run of the cleaner deletes, on either machine, until he has answered a `decide:` from us with each machine's dry-run list, taken after the socket fix with the desktop apps, Jobbi's sessions and heavy jobs running. Merging or installing must start no deletion.
- Done in dotfiles: `tmp-sweep` hands over to the cleaner only with `pibbi.tmpClean` true, else keeps its old rule (day-old mkdtemp folders).
- Dry runs of 04:45, both read: desktop 5895 would go, 2737 stay, nothing in use among them; laptop 0 would go, 486 stay. Lists: `~/.cache/573-dry/{desktop,laptop}.txt`. Neither covers session folders (none exist before the install) or tool caches. `settings.json` is shared through dotfiles, so `pibbi.tmpClean` switches both machines.
- CI on 1396e3f (03:28): Go and shards 2-4 green. Red: `no docs/wip on main` (expected until this folder goes) and shard 1/4, where `merge-train.test.ts` and `ready-gate.test.ts` time out at 600 s, as on `main` (#721, not ours; it blocks the merge until fixed). CI's diff coverage step waits for all shards, so it has not run; locally no changed Go line is uncovered (c787318).
- #577 fixed on the way: a stop that is refused is no longer reported as "stopped". Known gap: a `warned:` or `stopped` mail that fails to send is not retried.
- `heavy` books `provider-agnostic.test.ts` as L whatever `--size` says.

## Open decisions

`decide:` sent to herr-nilsson at about 04:47: turn deleting on? A (recommended): stay off, install, new lists after a day with session folders in them. B: on for both after the install. The merge does not wait for it.

## Next step

Order i731661 (herr-nilsson, 04:03), replaces the 05:15 plan; the 05:15 window is lifted:

1. Wait in the background until PR #723 (#721, the slow CI shard) has merged (agent `watch-723`, lost by a restart: start it again).
2. Then merge `origin/main` in, delete this folder, push, and run CI, `verify_gate` and the ready gate for PR #679 once each.

## Settled

- #575: a process whose `TMPDIR` lies in a session folder counts as using it (a detached merge train outlives its session).

## For the final report

- `bunx` and similar caches under the temp directory are now downloaded once per session.
- #658 filed: `restart.test.ts` flake, on `main` too.
- Nx's daemon sockets stay in `/tmp/.nx`.
