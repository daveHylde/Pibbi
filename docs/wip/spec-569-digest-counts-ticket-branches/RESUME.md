# Spec 569 (lone ticket)

- Issue: https://github.com/daveHylde/Pibbi/issues/569, worktree `/home/david/repos/Pibbi.spec-569-digest-counts-ticket-branches`, reports to herr-nilsson-pibbi as `spec569-owner`.
- Left to do per triage: commits on ticket branches count as the session's movement. The subagent half shipped in #528.
- Design: `Session.Head` becomes the newest commit of the session's branch and the local branches built on it (they contain its first commit after main).

## State

- In progress: #569 (branch `569-ticket-branch-commits`)

Next: merge the ticket, verify_gate, PR ready, CI, ready gate. Delete this file in the finishing commit.
