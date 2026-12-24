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
- Dry run, desktop, 02:27, KeePassXC, 28 Pi and 9 Claude processes and heavy jobs running: 4637 would go, 3379 stay. Checked with `~/.cache/573-dry/check.py`: no live process refers to an entry, none of its 58 sockets is bound. List: `~/.cache/573-dry/desktop.txt`.
- Dry run, laptop (`ssh laptop`, binary in `~/.cache/573-dry/` there), 02:27: 0 would go, 386 stay, but it booted at 22:34, so nothing could be 6 hours old. Run again from 04:45, list to `~/.cache/573-dry/laptop.txt`, and check it with `check.py` on the laptop. It drops off the network at times.
- Then the `decide:` to herr-nilsson-pibbi with both lists. The merge does not wait for the answer: deleting is off.
- CI on 1396e3f (03:28): Go and shards 2-4 green. Red: `no docs/wip on main` (expected until this folder goes) and shard 1/4, where `merge-train.test.ts` and `ready-gate.test.ts` time out at 600 s, as on `main` (#721, not ours; it blocks the merge until fixed). CI's diff coverage step waits for all shards, so it has not run; locally no changed Go line is uncovered (c787318).
- #577 fixed on the way: a stop that is refused is no longer reported as "stopped". Known gap: a `warned:` or `stopped` mail that fails to send is not retried.
- `heavy` books `provider-agnostic.test.ts` as L whatever `--size` says.

## Open decisions

None.

## Next step

Order i731661 (herr-nilsson, 04:03), replaces the 05:15 plan; the 05:15 window is lifted:

1. Wait in the background until PR #723 (#721, the slow CI shard) has merged (agent `watch-723`, lost by a restart: start it again).
2. Then merge `origin/main` in, delete this folder, push, and run CI, `verify_gate` and the ready gate for PR #679 once each.
3. Meanwhile, not before 04:45: the laptop's dry run (booted 22:33:40; agent `laptop-dry-run`, lost by a restart: start it again). Read it, then send the `decide:` with both lists.

## Settled

- #575: a process whose `TMPDIR` lies in a session folder counts as using it (a detached merge train outlives its session).

## For the final report

- `bunx` and similar caches under the temp directory are now downloaded once per session.
- #658 filed: `restart.test.ts` flake, on `main` too.
- Nx's daemon sockets stay in `/tmp/.nx`.
