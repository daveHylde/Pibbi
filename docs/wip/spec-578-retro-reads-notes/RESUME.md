# Resume: spec #578, PR #639

Spec: https://github.com/daveHylde/Pibbi/issues/578 (lone ticket). Worktree: `/home/david/repos/Pibbi.spec-578-retro-reads-notes`.

## State

- In progress: #578 (built; main merged in at 9cb3f1b, not pushed; review round 1 findings open)

`verify_gate` on 9cb3f1b: targeted check passed, full check not run, 6 + 2 findings. No fix is started: the Implementer was refused because of a session restart.

## Next step

1. One fresh `Implementer` (no `model`) in this worktree, with the fixes below. Failing test committed before each fix; every test run through `heavy`, `--test-concurrency=4`.
2. Delete this file in the finishing commit, then `verify_gate` again (it reviews only the fix and runs the full check).
3. Push, rewrite the PR body (its Checks section and the claim that a private note does not reach a public repo are out of date), post the gate's report, wait for CI with `ci-watch.sh`, run the ready gate.

## Fixes decided (`scripts/retro-check.ts`, `test/retro-check.test.ts`)

1. **Lost `run`.** `check` uses up the hourly look before it prints `run`, and `dispatch.sh` drops the verdict when paused or without a slot. Remember in the state (one optional field) that the last look found notes: while set and a run is allowed (`ran` a day ago, none running, no suggestion), `check` prints `run` each round without asking GitHub. Each hourly look refreshes it (false when none, or GitHub unreadable); `run` clears it, also when it finds no notes. Save the look's result with `update`, since GitHub is slow. Still at most one look an hour. The test asserting "the next look is an hour off" changes: repeated `run` with one look, `none` after a run.
2. **The same 20 notes block the rest.** Record when each note was last offered, whatever the outcome; offer least recently offered first, then most seen. Prune closed ones if simple, with no extra GitHub call. Test: over 20 notes and a run proposing nothing, the next day's run offers those left out. README states the limits (20 notes a run, 4000 characters each); correct the `openNotes` comment and the script header.
3. **Private note text in another repo's issue.** Proposer prompt, only when notes are offered: text or facts from a note go only in a proposal naming that note. Comments claim only what the code enforces (the repo guard); the rest is an instruction plus the user's yes on the card. No wording test.
4. **Untested guards.** No own checkout under `~/repos` → no `gh search`; `check` without `--checkout` → usage, exit 2.
5. **Stale claim.** README near line 1776, "Notes never get a triage label, so triage and agent queues skip them": an accepted note becomes `ready-for-agent`. Search README, `docs/`, `prompts/`, `skills/` for the same claim, and for what fixes 1 and 2 make wrong. Update `changelog.d/578-retro-reads-notes.md` if needed.

Dismissed: a daily model run on notes already offered and declined. The spec asks for `run` while a note is not yet suggested, and the limit is one run a day.
