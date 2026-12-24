# Session temp folders

Where `extensions/session-tmp.ts` puts each session's temp folder and the shared tool caches, and what a folder
records. Other programs read this: change it together with the extension.

## Places

`<cache>` is `$XDG_CACHE_HOME` when that is an absolute path, else `$HOME/.cache` (Go: `os.UserCacheDir()`).

| What | Path |
| --- | --- |
| Root of the session folders (mode 0700) | `<cache>/pibbi/tmp` |
| A session folder (mode 0700), its session's `TMPDIR` | `<cache>/pibbi/tmp/<6 characters>` |
| Shared tool caches, no session's | `<cache>/pibbi/shared/` |

Every directory directly in the root is a session folder. The name says nothing; the record does.

## Owner record

`<folder>/.owner.json`, one line of JSON:

```json
{"session":"0199c0de-0000-7000-8000-00001111aaaa","pid":4242,"started":"8734112"}
```

- `session`: pi's session id (string).
- `pid`: the process the session runs in (number).
- `started`: that process's start time, field 22 of `/proc/<pid>/stat` (clock ticks since boot), as a string.

It is written to `.owner.json.tmp` and renamed, so it is whole or not there. A folder with no record is one just being
made, or one whose making failed.

**Ended.** A session has ended when its process is gone: no process `pid`, or field 22 of its `stat` is not `started`
(the number was reused). A `stat` that is there and cannot be read says nothing: the session has not ended. Nothing is
written at the end. So:

- Several folders can name one process (`/new`, `/resume` and `/fork` switch sessions inside it). None has ended
  while it runs.
- An ended folder can come back: a resumed session takes its earlier folder and rewrites the record with its new
  process. Read the record again right before acting on it.
- A process can outlive its session with a `TMPDIR` inside the folder (a background merge train, a dev server).
- `jiti` in a folder is a link into the shared caches; never follow it.

**Removal.** Nothing removes a folder unless `pibbi.tmpClean` is `true` in Pi's `settings.json`; it is off by default.
With it on, `tingfinn tmp-clean` ([rules](../tingfinn/README.md#cleaning-tmp)) removes an ended session's folder 24
hours after it first saw the session gone, and keeps one whose record is there and cannot be read. It notes when it
saw that in `<folder>/.ended`, one line: `<pid> <started> <Unix time>`.
A note whose `pid` and `started` are not the record's counts for nothing, so a resumed session voids it.

## Who gets a folder

A session takes its folder as `TMPDIR` at its start. pi's bash tool, the verify gate's check and subagents, which run
in the same process, take it from that process. A `TMPDIR` that is neither empty, `/tmp` nor a folder in the root
was chosen by someone (a test run's own, say) and is kept: that session gets no folder and shares no caches. When the
folder cannot be made, the session works with `/tmp` and says so once.

## Shared tool caches

| Cache | Path in `<cache>/pibbi/shared/` | How it gets there |
| --- | --- | --- |
| Node's compile cache | `node-compile-cache` | `NODE_COMPILE_CACHE`, unless already set |
| jiti | `jiti` | each session folder's `jiti` links to it; jiti takes no directory from the environment |
| Nx's native files (`.nx`) | `nx-native-cache` | `NX_NATIVE_FILE_CACHE_DIRECTORY`, unless already set; Nx's compile cache follows `NODE_COMPILE_CACHE` |

Still written under `/tmp`:

- What pi writes before the extension loads, with the `TMPDIR` it was started with: `/tmp/jiti` (the compiled pi) and
  `/tmp/node-compile-cache` (pi installed with Node).
- Nx's daemon sockets, in `/tmp/.nx/<uid>/sockets`: Nx names `/tmp` itself, and a socket directory must not be shared
  between workspaces.
