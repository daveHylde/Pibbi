# Spec 620: slim-sync repeats its full fix and test run

Lone ticket, spec and ticket in one: https://github.com/daveHylde/Pibbi/issues/620

- Integration branch `spec/620-slim-sync-repeats`, worktree `/home/david/repos/Pibbi.spec-620-slim-sync-repeats`
- Ticket branch `620-slim-sync-repeats`, worktree `/home/david/repos/Pibbi.620-slim-sync-repeats` (local only, no commits of its own)
- Both were at `origin/main` 4cf6f9a when this was written. No PR.

## State

- In progress: #620 (implementer dispatched)

Resumed by i731548 (the pause i731257 no longer holds). Also in scope: slim-sync must never move the installed checkout.

## Next step

Merge `origin/main` into both branches, then dispatch one `Implementer` for #620. First failing test: a subagent
session starts no `slim-sync` and leaves the drift report and the attempt file unchanged. After its merge: draft PR,
finishing commit (deletes this file), `verify_gate`.

## Found while reading

- `syncDrift` in `extensions/slim.ts` writes or deletes the drift report on three paths: `before_agent_start`, `accept`,
  and `before_provider_request` (a stale block). The subagent rule has to cover them all.
- Existing subagent marker: `<active_agent name=` in the system prompt (`SUBAGENT_MARKER` in `extensions/core-rules.ts`,
  the `subagent` const in `slim.ts`). Not checked: whether it is visible in `before_agent_start`.
- slim-sync's own check runs (`SLIM_SYNC_RUN`) must still write the report.
- Attempt files in the old `{key, at}` shape are on disk; reading one must not crash.
- The `/slim-sync` handler shows the log's last `OK:`, `SKIP:` or `no drift` line, so the "another run is active" exit
  needs one of those forms. `--check-only` with the lock held must not claim "no drift".
- Mail tests: `mail.sh` (about line 248) builds the remote path from its own folder under `~/.pi/agent/git/`; the tests'
  fake machine only has `Pibbi`. Plan: fix the test side, since `fix/mail-kept-when-read` changes `mail.sh`.

## Open decisions

None.
