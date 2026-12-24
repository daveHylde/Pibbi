# Spec #573: session temp folders, cleaner, runaway stop

- Spec: https://github.com/daveHylde/Pibbi/issues/573 (tickets #574-#577)
- Integration worktree: `/home/david/repos/Pibbi.spec-573-session-temp-folders`, branch `spec/573-session-temp-folders`
- Order: #574 → #575 and #577 in parallel → #576 (dotfiles `main`, falls back to `tmp-sweep` until the installed Pibbi has the cleaner)
- After the merge and herr-nilsson's install: #576's dry run read-through, then its first real run

## State

- Done: #574
- Done: #575
- Done: #577
- In progress: #576 (timer live in dotfiles, still on the old rule until Pibbi is installed; left: read the dry run before the merge, `~/.cache/573-dry/list.txt`, and the first real run after the install)

## Notes from 24 December 2026

- #574, #575 and #577 are landed. Fixed after a dry run: a running X server's `/tmp/.X0-lock` was listed for removal.
- **Blocks the merge, not started:** the dry run of 02:14 lists `/tmp/keepassxc-david.socket` while KeePassXC listens on it. Qt binds under a temporary name and renames, so `/proc/net/unix` has the old path. Fix in `tingfinn/internal/dash/tmpclean_use_linux.go`: read bound sockets by file inode and device through NETLINK_SOCK_DIAG (AF_UNIX, all states, UDIAG_SHOW_VFS; its device is the kernel's encoding, major<<20|minor, not `st_dev`), with `golang.org/x/sys/unix` only. A failed read: socket files stay. Red test first, on sockets the test binds and renames under `t.TempDir()`; README § Cleaning /tmp to match. One fresh `Implementer`, in this worktree.
- Then: a new dry run (`tmp-clean -n` from a binary built outside the repo), read for files a live process uses, sockets by inode too (`ss -xle`). The rest of the 02:14 list was read and is fine.
- Then `origin/main` merged in, this folder deleted, and `verify_gate`, not before 05:15 (standing order: no L, XL or XXL heavy job and no `verify_gate` from 03:15 to 05:15, none put in line after 02:55).

## Open decisions

None.

## Next step

The socket fix in the notes below.

## Settled

- #575: a process whose `TMPDIR` lies in a session folder counts as using it (a detached merge train outlives its session).

## For the final report

- `bunx` and similar caches under the temp directory are now downloaded once per session.
- #658 filed: `restart.test.ts` flake, on `main` too.
- Nx's daemon sockets stay in `/tmp/.nx`.
