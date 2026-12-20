# RESUME — spec/320-orchestrator-mail-ping-pong

- Spec: https://github.com/daveHylde/Pibbi/issues/320 (lone ticket = spec); PR #331 (draft)
- Integration worktree: ~/repos/Pibbi.spec-320-orchestrator-mail-ping-pong
- Session: spec320-owner, reports to lille-gubben-jobbi via herr-nilsson/mail.sh
- Tickets: #320 in flight (worktree ~/repos/Pibbi.320-standing-orders)
- Design: herr-nilsson writes standing orders (rules, pause) to `<agent dir>/herr-nilsson/<owner_repo>.orders.md`; capacity.sh holds on pause; drive-check.sh wakes on orders change; lille-gubben reads orders each Drive pass, batches mail up; herr-nilsson batches decided: into one mail.
- Next: merge ticket, rebase on origin/main (spec326 touches lille-gubben), verify_gate, ready.
- Open decisions: none
