# Spec 542: start.sh never sends a slow first prompt twice

- Spec (lone ticket): https://github.com/daveHylde/Pibbi/issues/542
- Worktree: /home/david/repos/Pibbi.spec-542-start-never-sends-twice

## State

- In progress: #542 (ticket branch 542-start-never-sends-twice)

Decision: an accepted prompt is never sent again to a live session. start.sh waits once more; still no turn, it fails and leaves the tab.
Next: merge the ticket, verify_gate, ready gate.
