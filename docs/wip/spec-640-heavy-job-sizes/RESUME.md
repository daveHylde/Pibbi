# Resume: spec 640, heavy job sizes

- Spec: https://github.com/daveHylde/Pibbi/issues/640 (owner `spec640-owner`, reports to herr-nilsson-pibbi)
- Worktree: /home/david/repos/Pibbi.spec-640-heavy-job-sizes, branch `spec/640-heavy-job-sizes`, PR #652 (draft)
- Unpushed work on disk: `D=/home/david/.pi/agent/herr-nilsson/tmp/spec640` with `dotfiles-643`, `640-contract.md`, `640-orientation.md`
- Pibbi branches, pushed: `643-room-and-holding`, `645-board-shows-room`; the dotfiles work is also on that repo's branch `wip/pibbi-643` (never merge it to main unfinished: main is live)
- #643's builder deleted the contents of /run/user/1000, /run/heavy and /run/media/david at 13:42 on 23 December: a heredoc of a test script ended at an inner EOF, and the rest ran in the real shell with `T` empty. Before anything under tests/heavy runs again: write such scripts with the write tool, `${T:?}` in every delete and chmod, check that the file is whole. `$D/room.CUT-OFF-DO-NOT-RUN.txt` is that file: never run it.
- Next: merge #643 then #645, `heavy` of #643 live, then verify_gate and the ready gate. #646 in its own PR after #549.

## State

- Done: #641 (live in the dotfiles)
- Done: #642 (merged; its `heavy` part is live)
- In progress: #643 (resumed 23 December by i731314, agent `room-643`, see below)
- Left off: #644 (builds over twice as slow; #673 measures the parts; stays open)
- In progress: #645 (built and read, waits for the merge of #643)
- Not started: #646 (#549 is merged; waits for #643 only)

## Open decisions

- Decided (i731142): PR #652 ships #641 to #645 and closes neither #640 nor #646; #646 gets its own PR once #549 is merged.
- Decided by herr-nilsson (q731174, not by David): #644 stays off and #640 ships without it. After the repair: file a separate ticket that measures the three parts one by one; take `Closes #644` out of PR #652, and say in its body that .NET compiling is not counted or held to its cores yet.
- The USB stick SANDISK64GB is handled with David in tab `ask usb`: touch nothing on it, prepare no recovery.


## Resumed (i731314, 23 December, about 14:50)

Finish #643 first: #684 builds on its branch. The stop below no longer holds for this spec. #634 and #631 have the heavy slots and CI first: merge after them, and keep [skip ci] on pushes until then. The fit interface is described in my comment on #684; say there if it changes.

Agreed with spec684-owner: they add `line fits heavy --size <s>`, `heavy --now <file>`, `machine` and `copy_s` in runs.jsonl, and a hook in `wait_for_room` at the first `wait`. Mail spec684-owner when the output of `line wait` or `wait_for_room` changes, and when #643 merges. Never rewrite pushed history on the two #643 branches.

## Stopped (i731292, 23 December), lifted

David wants everything else stopped until #523 and #614 are merged. No ready gate, merge or CI until herr-nilsson mails. The last commit has [skip ci]: the next real push starts CI again.

#643, what is left:

- `heavy` in `$D/dotfiles-643` takes room, sets the core limit and `HEAVY_CORES`, records `held_back`, and falls back without `line wait`. 4 of 107 checks in `tests/heavy/line` fail, causes not examined (`$D/line-643.log`): "a new waiter goes before old ones", "and it was first", "nor a process that goes on asking for it", "without the right to write there it is in the user's store".
- Not started: `room` in the machine files (desktop-jobbi 16/32, small 4/4; omarchy 10/24, small 2/2), the `sizes/` line in `system/heavy/heavy.tmpfiles`, the CI runner, the container tests, docs and changelog, the other readers of `HEAVY_SLOTS` (`capacity.sh`, `PENDING.md`), the share of jobs with a size.
- Handover today, mean of 5 at load 48: Node start 33 ms, loading slots.ts 107 ms, one ask 104 to 123 ms, flock 1 ms, scope 9 ms. The 2 s sleep, one job at a time through the gate and a 10 s ask interval while blocked there add to it. Not proven that this explains waits of 91 to 145 s.
- Next: a fresh Implementer debugs the 4 failures, then does the list above; then merge #643, then #645.
