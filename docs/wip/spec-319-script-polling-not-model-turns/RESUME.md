# RESUME — spec 319

- Spec: https://github.com/daveHylde/Pibbi/issues/319 (lone ticket = spec)
- Integration worktree: ~/repos/Pibbi.spec-319-script-polling-not-model-turns (branch spec/319-script-polling-not-model-turns)
- Owner: spec319-owner, reports to lille-gubben-jobbi via herr-nilsson/mail.sh
- Tickets: #319 — in flight (implementer on branch 319-ci-watch-drive-check)
- Decisions:
  - CI wait: `skills/pibbi/herr-nilsson/ci-watch.sh <pr>` detached; claims mailbox `ci-<pane>` and mails result; no extension wake → started with HERDR_PANE_ID unset, `ci-watch.sh --wait <pr>` check-ins of at most 5 minutes. Uses `gh pr checks --watch` (all checks, not one workflow run).
  - Drive: nilsson-inbox runs `skills/pibbi/lille-gubben/drive-check.sh` async on each drive tick; wakes model only on fingerprint change (or check error, a crash named with its exit code); no backstop.
- Next: merge implementer branch, verify_gate, PR, rebase on origin/main, mail ready.
