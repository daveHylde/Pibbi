# Resume: spec 640, heavy job sizes

- Spec: https://github.com/daveHylde/Pibbi/issues/640 (owner `spec640-owner`, reports to herr-nilsson-pibbi)
- Worktree: /home/david/repos/Pibbi.spec-640-heavy-job-sizes, branch `spec/640-heavy-job-sizes`, PR #652 (draft)
- Unpushed work on disk: `D=/home/david/.pi/agent/herr-nilsson/tmp/spec640` with `dotfiles-643`, `640-contract.md`, `640-orientation.md`
- Pibbi branches, pushed: `643-room-and-holding`, `645-board-shows-room`; the dotfiles work is also on that repo's branch `wip/pibbi-643` (never merge it to main unfinished: main is live)
- #643's builder deleted the contents of /run/user/1000, /run/heavy and /run/media/david at 13:42 on 23 December: a heredoc of a test script ended at an inner EOF, and the rest ran in the real shell with `T` empty. Before anything under tests/heavy runs again: write such scripts with the write tool, `${T:?}` in every delete and chmod, check that the file is whole. `$D/room.CUT-OFF-DO-NOT-RUN.txt` is that file: never run it.
- Next: see "Next steps".

## State

- Done: #641 (live in the dotfiles)
- Done: #642 (merged; its `heavy` part is live)
- Done: #643 (built and merged here; its `heavy` is NOT live, not reviewed)
- Left off: #644 (builds over twice as slow; #673 measures the parts; stays open)
- Done: #645 (merged here)
- Not started: #646 (#549 is merged; waits for #643 only)

## Open decisions

- Decided (i731142): PR #652 ships #641 to #645 and closes neither #640 nor #646; #646 gets its own PR once #549 is merged.
- Decided by herr-nilsson (q731174, not by David): #644 stays off and #640 ships without it. After the repair: file a separate ticket that measures the three parts one by one; take `Closes #644` out of PR #652, and say in its body that .NET compiling is not counted or held to its cores yet.
- The USB stick SANDISK64GB is handled with David in tab `ask usb`: touch nothing on it, prepare no recovery.


## Resumed (i731314, 23 December, about 14:50)

Finish #643 first: #684 builds on its branch. The stop below no longer holds for this spec. #634 and #631 have the heavy slots and CI first: merge after them, and keep [skip ci] on pushes until then. The fit interface is described in my comment on #684; say there if it changes.

Agreed with spec684-owner: they add `line fits heavy --size <s>`, `heavy --now <file>`, `machine` and `copy_s` in runs.jsonl, and a hook in `wait_for_room` at the first `wait`. Mail spec684-owner when the output of `line wait` or `wait_for_room` changes, and when #643 merges. Never rewrite pushed history on the two #643 branches.

## Next steps (23 December, after the merges)

main is merged in. Bare and green after the merges: room, slot-line, slots, spec-slots, heavy-size, test-limit, typecheck, tingfinn `internal/dash`. `tests/heavy/line` passed in the builder's run. Never run yet: the container tests `tests/heavy/run`, the CI runner tests, check:diff, the verify gate.

1. Reviewed (`5c00762..ddbefe8`): 3 blocking findings, so do not take it live: two savers of one user can block each other forever; 5 s of listener silence means an uncapped fallback; unchecked numbers from `sizes/` in bash arithmetic. Agent `fix-heavy-643` fixes these and the minor ones on `wip/pibbi-643`. Left as it was: SIGTERM to `heavy` alone leaves its job running. Update `heavy` only through git (new inode), never in place.
2. Done: all findings of both reviews fixed (dotfiles `4e601ba`, read by me); `tests/heavy/line` all passed. Run it with `PIBBI=<spec worktree>`: the installed Pibbi has no room.ts, so without it 19 checks fail. spec684-owner knows of `wait_for_room` up to `0175b90`.
3. verify_gate passed on `dac06ac` (round 3). i731386: PR #652 goes right after #687, not after #612; herr-nilsson mails when #687 is merged. Then:
   - Merge main. The two conflicts (AGENTS.md, package.json) are solved in the rehearsal commit `3db672a`, which rerere reuses: take #687's text, with `HEAVY_CORES` in the 3 test scripts and in AGENTS.md. Targeted tests, no second verify_gate.
   - Move this file to `$D/RESUME.md` and delete `docs/wip/spec-640-heavy-job-sizes` (CI fails while docs/wip holds a file). Last commit without [skip ci].
   - PR ready, CI, ready gate. It closes #641, #642, #643 and #645, not #640, #644, #646 or #694.
4. Mail herr-nilsson BEFORE `heavy` goes live: he picks the moment (i731386). Run the container tests `tests/heavy/run` and the CI runner tests first. Then `heavy` live: merge dotfiles main into `wip/pibbi-643`, push it to dotfiles main. PENDING.md there has a setup step for the user (`system/heavy/setup`); on the CI host update the installed Pibbi before `ci-runner/setup`.
5. Mail spec684-owner that #643 is merged. Measure the handover live: in the sandbox 418 to 1196 ms before, 119 to 212 ms now; the cause of the 91 to 145 s waits is not proven.
6. #646 in its own PR.
