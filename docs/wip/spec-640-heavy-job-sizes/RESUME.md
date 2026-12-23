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
- In progress: #644 (measured: builds over twice as slow, 30 to 54 s against 90 to 125 s, so left off; stays open)
- Not started: #645
- Not started: #646

## Open decisions

- Decided (i731142): PR #652 ships #641 to #645 and closes neither #640 nor #646; #646 gets its own PR once #549 is merged.
- Decided by herr-nilsson (q731174, not by David): #644 stays off and #640 ships without it. After the repair: file a separate ticket that measures the three parts one by one; take `Closes #644` out of PR #652, and say in its body that .NET compiling is not counted or held to its cores yet.
- The USB stick SANDISK64GB is handled with David in tab `ask usb`: touch nothing on it, prepare no recovery.

## Paused for the reboot (i731195, 23 December, about 13:59)

- No subagent or background job runs; all three builders had ended before the pause.
- Not pushed: `spec/640-heavy-job-sizes` (the last `docs(wip)` commits), `642-size-from-records`, `643-room-and-holding`, and `main` of the three clones in `$D`.
- Start nothing until herr-nilsson mails after the reboot. Then check that `gh auth status`, `git fetch`, `systemctl --user` and `/run/heavy` work, claim the inbox (`mail.sh claim spec640-owner`), and go on at **Next** above.
