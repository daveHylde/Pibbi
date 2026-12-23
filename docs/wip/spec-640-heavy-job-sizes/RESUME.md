# Resume: spec 640, heavy job sizes

- Spec: https://github.com/daveHylde/Pibbi/issues/640 (owner `spec640-owner`, reports to herr-nilsson-pibbi)
- Worktree: /home/david/repos/Pibbi.spec-640-heavy-job-sizes, branch `spec/640-heavy-job-sizes`, PR #652 (draft)
- Unpushed work on disk: `D=/home/david/.pi/agent/herr-nilsson/tmp/spec640` with `dotfiles-642`, `dotfiles-643`, `dotfiles-644`, `640-contract.md` (its /tmp/dotfiles-<n> paths are now `$D/dotfiles-<n>`), `640-orientation.md`
- Pibbi branches, committed and not pushed: `642-size-from-records`, `643-room-and-holding`
- #643's builder deleted the contents of /run/user/1000, /run/heavy and /run/media/david at 13:42 on 23 December: a heredoc of a test script ended at an inner EOF, and the rest ran in the real shell with `T` empty. Before anything under tests/heavy runs again: write such scripts with the write tool, `${T:?}` in every delete and chmod, check that the file is whole. `$D/room.CUT-OFF-DO-NOT-RUN.txt` is that file: never run it.
- Next, once herr-nilsson mails that the machine is repaired: guard tests/heavy/*, merge #642, go on with #643 in a fresh Implementer (left: `heavy`'s waiting loop and core limit, CI runner, machine files, docs, the share report), then #645, then verify_gate

## State

- Done: #641 (live in the dotfiles)
- In progress: #642 (built, targeted tests pass; not merged; `heavy` part in dotfiles-642)
- In progress: #643 (Pibbi side committed: status JSON, room, `line wait`; `heavy` not started)
- In progress: #644 (measured: builds over twice as slow, 30 to 54 s against 90 to 125 s, so left off; David decides)
- Not started: #645
- Not started: #646

## Open decisions

- Decided (i731142): PR #652 ships #641 to #645 and closes neither #640 nor #646; #646 gets its own PR once #549 is merged.
- Open, David: #644 off, on, or a part of it.
- Open, David: did the USB stick SANDISK64GB hold files? It is empty since 13:42.
