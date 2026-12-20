# RESUME — spec/320-orchestrator-mail-ping-pong

- Spec: https://github.com/daveHylde/Pibbi/issues/320 (lone ticket = spec); PR #331 (draft)
- Integration worktree: ~/repos/Pibbi.spec-320-orchestrator-mail-ping-pong
- Session: spec320-owner, reports to lille-gubben-jobbi via herr-nilsson/mail.sh
- Tickets: #320 PARKED, no code written (lille-gubben STOP: retro set ships as one PR by spec326-owner)
- Design: herr-nilsson writes standing orders (rules, pause) to `<agent dir>/herr-nilsson/<owner_repo>.orders.md`; capacity.sh holds on pause; drive-check.sh wakes on orders change; lille-gubben reads orders each Drive pass, batches mail up; herr-nilsson batches decided: into one mail.
- Left: all of #320 — red tests (capacity.test.ts pause with/without --ticket via CAPACITY_ORDERS; drive-check.test.ts orders change; prompts.test.ts wording), capacity.sh pause hold, drive-check.sh orders fingerprint, lille-gubben / herr-nilsson SKILL.md + README + CHANGELOG.
- Open decisions: none
