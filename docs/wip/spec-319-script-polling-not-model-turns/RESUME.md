# RESUME — spec 319

- Spec: https://github.com/daveHylde/Pibbi/issues/319 (lone ticket = spec)
- Integration worktree: ~/repos/Pibbi.spec-319-script-polling-not-model-turns (branch spec/319-script-polling-not-model-turns)
- Owner: spec319-owner, reports to lille-gubben-jobbi via herr-nilsson/mail.sh
- Tickets: #319 — merged into integration; gate round 1 findings being fixed on 319-ci-watch-drive-check (fix-319 subagent)
- Gate quirk: verify_gate on the integration worktree sees no diff (mergeAdjusted folds the --no-ff ticket merge into its base); gate the ticket worktree (same tree) instead.
- Decisions:
  - CI wait: `skills/pibbi/herr-nilsson/ci-watch.sh <pr>` detached; claims mailbox `ci-<pane>` and mails result; no pane → exit file + one blocking wait. Uses `gh pr checks --watch` (all checks, not one workflow run).
  - Drive: nilsson-inbox runs `skills/pibbi/lille-gubben/drive-check.sh` async on each drive tick; wakes model only on fingerprint change (or check error). Backstop dropped (spec: only on change).
- Dismissed: `gh run watch` → `gh pr checks --watch` (covers every check); ci-watch.sh stays beside mail.sh (serves all shipping sessions).
- Next: merge fix commits, verify_gate rerun, PR, rebase on origin/main, mail ready.
