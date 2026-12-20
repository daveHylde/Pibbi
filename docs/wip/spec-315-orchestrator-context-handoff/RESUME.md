# RESUME — spec/315-orchestrator-context-handoff

- Spec: https://github.com/daveHylde/Pibbi/issues/315 (lone ticket, one-ticket spec)
- Integration worktree: ~/repos/Pibbi.spec-315-orchestrator-context-handoff
- Ticket worktree: ~/repos/Pibbi.315-orchestrator-handoff-threshold (in flight)
- Started by lille-gubben-jobbi; report as p315 via herr-nilsson/mail.sh.
- Decision: tooling enforces the ~40k handoff for orchestrators (nilsson-inbox knows their mailbox role); an orchestrator that ignores the prompt is handed off by the extension (`/handoff-to` the ledger). Workers (a `started by lille-gubben-` kickoff on the branch) are prompted past ~130k, never forced.
- Next: implementer finishes ticket → merge → draft PR → verify_gate → ready.
