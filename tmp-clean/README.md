# tmp-clean

`tmp-clean` removes what nothing needs any more in the temp directory, once deleting is switched on. `tmp-clean -n` (or `--dry-run`) removes and writes nothing and lists each entry with its size, age and reason. It works
on `/tmp` (always, whatever `TMPDIR` says) and on `<cache>/pibbi/`
([session temp folders](../docs/session-temp-folders.md)).

## Cleaning /tmp

**Deleting is off** until Pi's `settings.json` (in `$PI_CODING_AGENT_DIR`, else `~/.pi/agent`) has
`"pibbi": {"tmpClean": true}`, the JSON boolean; a missing or unreadable file, invalid JSON or any other value is off.
While off, a run without `-n` removes and writes nothing (no `.ended` note, log or lock), prints one line (that deleting
is off, the setting, how many entries and how much would go; a shared cache counts as one entry) and exits 0. `-n` is the same either way. A session's 24 hours therefore count from the first run after switching
on, however long ago it crashed.

When on:

| What | Goes when |
| --- | --- |
| A session's folder | 24 hours after its session ended. The end counts from when a run first saw the session's process gone |
| A session folder without an owner record | nothing in it has changed for 24 hours |
| Any other entry of yours in `/tmp`, whatever its name | nothing in it has changed for 6 hours |
| A file in a shared tool cache | it was not read or changed for 7 days; the directories stay |

From 80% full (inodes or space of `/tmp`'s file system or of your quota on it) the 24 and the 6 hours are both 1 hour.
Changed is the newest modification or change time of anything in the entry.

A session's process is gone when `/proc` has none of its number, only a zombie, or one that started at another time. A
session folder whose owner record is there and cannot be read (no permission, a link, not the JSON it should be), or
whose process's `stat` cannot be read, stays. The record is read after the folder is walked, so a session resumed
meanwhile keeps its folder.

An entry stays, however old, when something in it belongs to another user, cannot be read, or is used by a running
process: an open or mapped file, a working or root directory, a program run from it, a path on a command line or in
`TMPDIR` (the only variable read, never printed), a bound socket, a mount, or a pid file (`pid`, `*.pid`, or a
lock file `*lock` that starts with a process number, as an X server's) whose process runs. A file or directory
under a file lock stays too (`/proc/locks`, matched by inode alone). A running session's folder always stays. Use is read again before a removal (a reading at most a second old). No link is followed
and no mount crossed.

A socket is told by the file it is, so one renamed since it was bound stays too (KeePassXC's, as Qt binds under a
temporary name and renames): the kernel's socket list (`NETLINK_SOCK_DIAG`) names the file's inode, matched alone.
That list covers the run's own network namespace; a socket of another is told by the path in `/proc/net/unix`, the
name it was bound under. When the list cannot be read whole, every socket file stays (`cannot be checked`) and the rest
of the run goes on.

**Not seen.** A process that may not be looked into (another user's, root's, `ssh-agent`) shows only its command line,
its file locks, and its sockets and mounts where it shares the run's namespaces. A file it merely holds open, its
working directory and its `TMPDIR` are not seen, so such an entry goes by its age alone. There is always such a process,
so keeping all that one might use would keep everything for ever.

A removing run prints each removal and appends it to `<cache>/pibbi/tmp-clean.log` (started anew over 1 MiB, the last
one kept as `tmp-clean.log.old`). One run removes at a time: a second says `another run is going` and exits 0. A run
that could not remove something goes on with the rest and exits 1. Without Linux's `/proc` it removes nothing, says so
and exits 1.

Pibbi installs no timer: run it every 10 minutes from a timer of your own. `build.sh` builds it (needs Go) and prints the
binary's path: `"$(<Pibbi>/tmp-clean/build.sh)"`.

## Develop

`go vet ./... && go test ./...` in this folder, the tests through `heavy` where there is one.
