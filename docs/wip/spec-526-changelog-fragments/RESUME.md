# Spec 526: changelog fragments

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/526 (the PR also closes #518)
- PR: https://github.com/daveHylde/Pibbi/pull/626, ready for review
- Integration worktree: /home/david/repos/Pibbi.spec-526-changelog-fragments
- Owner: spec526-owner, reports to herr-nilsson-pibbi

## State

- Done: #526 (built, all review findings fixed, 06d2599)
- Not pushed: every commit after e37b834 on this branch, this note included. GitHub login broken since 13:42 on 23 Dec.
- No subagent or background job was running at the pause (instruction i731197).
- CI on e37b834 is red from one restart.test.ts test this PR does not touch: #657. Same area: #551.
- Decision q731130: no second verify_gate; CI on the final head plus the one review replace it. That review is done (3 non-blocking findings, fixed in 08ec7dd, df69363, 06d2599).

## Next step

Only after herr-nilsson mails that the reboot is over and GitHub works:
1. `mail.sh claim spec526-owner`, reread the standing orders.
2. Fetch, merge origin/main, move any new [Unreleased] entry of ours to a fragment if the check says so.
3. Delete this file, commit, run changelog-verified.ts and typecheck, push.
4. Post the second review's result on the PR (not posted yet), start ci-watch.sh 626.
5. CI green: ready gate. The same restart test red again: find its cause first, never merge around it.
6. After the merge: remove both worktrees, mail done:, name #657.
