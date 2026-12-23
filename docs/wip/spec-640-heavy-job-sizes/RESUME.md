# Resume: spec 640, heavy job sizes

- Spec: https://github.com/daveHylde/Pibbi/issues/640 (owner `spec640-owner`, reports to herr-nilsson-pibbi)
- Worktree: /home/david/repos/Pibbi.spec-640-heavy-job-sizes, branch `spec/640-heavy-job-sizes`, PR #652 (draft)
- Unpushed work on disk: `D=/home/david/.pi/agent/herr-nilsson/tmp/spec640` with `dotfiles-643`, `640-contract.md`, `640-orientation.md`
- Pibbi branches, not pushed: `643-room-and-holding`, `645-board-shows-room`
- #643's builder deleted the contents of /run/user/1000, /run/heavy and /run/media/david at 13:42 on 23 December: a heredoc of a test script ended at an inner EOF, and the rest ran in the real shell with `T` empty. Before anything under tests/heavy runs again: write such scripts with the write tool, `${T:?}` in every delete and chmod, check that the file is whole. `$D/room.CUT-OFF-DO-NOT-RUN.txt` is that file: never run it.
- Next: merge #643 then #645, `heavy` of #643 live, then verify_gate and the ready gate. #646 in its own PR after #549.

## State

- Done: #641 (live in the dotfiles)
- Done: #642 (merged; its `heavy` part is live)
- In progress: #643 (Pibbi side committed; `heavy`, CI runner, machine files, docs being built in `$D/dotfiles-643`)
- Left off: #644 (builds over twice as slow; #673 measures the parts; stays open)
- In progress: #645 (built and read, waits for the merge of #643)
- Not started: #646 (#549 is merged; waits for #643 only)

## Open decisions

- Decided (i731142): PR #652 ships #641 to #645 and closes neither #640 nor #646; #646 gets its own PR once #549 is merged.
- Decided by herr-nilsson (q731174, not by David): #644 stays off and #640 ships without it. After the repair: file a separate ticket that measures the three parts one by one; take `Closes #644` out of PR #652, and say in its body that .NET compiling is not counted or held to its cores yet.
- The USB stick SANDISK64GB is handled with David in tab `ask usb`: touch nothing on it, prepare no recovery.

