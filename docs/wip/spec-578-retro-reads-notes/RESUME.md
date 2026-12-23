# Spec 578: the automatic retro also reads the open retro notes

Lone ticket https://github.com/daveHylde/Pibbi/issues/578, draft PR #639. Integration worktree `~/repos/Pibbi.spec-578-retro-reads-notes`; the ticket worktree `~/repos/Pibbi.578-retro-notes-source` is merged here (removed at the end).

## State

- In progress: #578 (built, reviewed, findings fixed; not pushed)

No subagent or background job runs. **Not pushed:** everything after 5fd1ab4 (the review fixes, 9 commits, and this note). GitHub logins on this machine were gone at 13:56 on 23 Dec.

## Done

- verify_gate failed only on the known race #551 (`cannot write …/drain/spec3-owner.json` in `test/rollout.test.ts`, same text as the issue); this occurrence is commented on #551.
- herr-nilsson, q731145: go on without the gate when CI `pi latest` and `pi 1.7.0` are both green on the final head, and one CombinedReviewer on Opus has read the whole diff with its blocking findings fixed.
- That review ran on 5fd1ab4: 2 blocking findings and 4 smaller ones fixed. Targeted tests green (retro-check 42, dispatch 53, prompts 69), typecheck clean. Added-line coverage is not checked locally; CI does it.
- Left out, non-blocking: unused friction stays handled after a note is picked; a no after a half-failed yes leaves `ready-for-agent`; the prompt limit counts characters, not bytes.

## Next (once herr-nilsson mails after the reboot and gh works)

1. Read the fix diff `git diff 5fd1ab4..HEAD` (nobody has reviewed it yet); on Node 22 a type-stripping warning on stderr could make `dispatch.sh` report each round.
2. Merge `origin/main`, delete this file, push.
3. In PR #639, say that verify_gate failed on the known race #551 and what replaced it, and post the review's findings and fixes. Mark it ready.
4. `ci-watch.sh 639` in the background; both jobs green → read the standing orders, run the ready gate.
