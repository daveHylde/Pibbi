# RESUME — spec/314-cap-implementation-sessions

- Spec: daveHylde/Pibbi#314 (lone ticket, one-ticket spec). Started by lille-gubben-jobbi; session name p314.
- Integration worktree: ~/repos/Pibbi.spec-314-cap-implementation-sessions
- Ticket worktree: ~/repos/Pibbi.314-cap-implementation-sessions (branch 314-cap-implementation-sessions)
- Done: none. In flight: #314 (one implementer).
- Next: merge ticket, verify_gate, PR, mail `ready #<pr>`.
- Decisions: sessions counted as local herdr agents named `spec<n>-owner`, `CAPACITY_SESSIONS_MAX` 3, hold at ≥ max;
  implementation sessions run `capacity.sh --ticket` (skips the session ceiling) and one ticket subagent at a time.
