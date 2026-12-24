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
- **Blocks the merge, not started:** the dry run of 02:14 lists `/tmp/keepassxc-david.socket` while KeePassXC listens on it. Qt binds under a temporary name and renames, so `/proc/net/unix` has the old path. Fix in `tingfinn/internal/dash/tmpclean_use_linux.go`: read bound sockets by file inode and device through NETLINK_SOCK_DIAG (AF_UNIX, all states, UDIAG_SHOW_VFS; its device is the kernel's encoding, major<<20|minor, not `st_dev`), with `golang.org/x/sys/unix` only. A failed read: socket files stay. Red test first, on sockets the test binds and renames under `t.TempDir()`; README § Cleaning /tmp to match. One fresh `Implementer`, in this worktree.
- **Order i731623 (herr-nilsson), binding:** no timer or tingfinn run of the cleaner deletes, on either machine, until he has answered a `decide:` from us with each machine's dry-run list, taken after the socket fix with the desktop apps, Jobbi's sessions and heavy jobs running. Merging or installing must start no deletion.
- **Blocks the merge, not started:** deleting off by default. Only `pibbi.tmpClean: true` (a JSON boolean) in Pi's settings.json (`$PI_CODING_AGENT_DIR` or `~/.pi/agent`) lets `tmp-clean` remove; missing, unreadable, invalid or any other value is off. Checked in the command itself, which every caller passes through. Off: a run without `-n` removes and writes nothing (no `.ended` mark, log or lock), prints one line (off, the setting, how many and how much would go, `-n` lists them) and exits 0; the board starts none. Red tests first with a made-up agent directory; README.md's settings, `tingfinn/README.md`, `docs/session-temp-folders.md`, `changelog.d/575-tmp-clean.md` and #577's texts to match.
- Done in dotfiles: `tmp-sweep` hands over to the cleaner only with `pibbi.tmpClean` true, else keeps its old rule (day-old mkdtemp folders).
- The other machine is `laptop` in `herdr machine list`; the ssh name `omarchy` does not resolve. Its dry run needs a way in, or a session there.
- Then: a new dry run (`tmp-clean -n` from a binary built outside the repo), read for files a live process uses, sockets by inode too (`ss -xle`). The rest of the 02:14 list was read and is fine.
- Then `origin/main` merged in, this folder deleted, and `verify_gate`, not before 05:15 (standing order: no L, XL or XXL heavy job and no `verify_gate` from 03:15 to 05:15, none put in line after 02:55).

## Open decisions

None.

## Next step

The two changes below, by one fresh `Implementer` in this worktree (refused twice at 02:16, before a restart).

## Settled

- #575: a process whose `TMPDIR` lies in a session folder counts as using it (a detached merge train outlives its session).

## For the final report

- `bunx` and similar caches under the temp directory are now downloaded once per session.
- #658 filed: `restart.test.ts` flake, on `main` too.
- Nx's daemon sockets stay in `/tmp/.nx`.
