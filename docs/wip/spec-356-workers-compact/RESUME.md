# Spec #356: workers compact instead of handing off

Spec: https://github.com/daveHylde/Pibbi/issues/356 (its body is ticket one; sub-issues #451, #432, #458).
Worktree: /home/david/repos/Pibbi.spec-356-workers-compact, branch `spec/356-workers-compact`.
Owner: herdr agent `spec356-owner`, started by the dispatcher for herr-nilsson-pibbi.

## State

- In progress: #356 (implementer started)
- In progress: #451 (diagnosing the cause, no fix yet)
- Todo: #432 (after #356)
- Todo: #458 (needs David: who owns the timers)

## Decisions

- After a compaction a worker is reminded to re-read its kickoff's skill, standing orders and RESUME.md: the handoff used to do that.

## Next

Merge #356, then #432, then #451 and #458 once settled. PRs #471, #476 and #491 may touch the same files: merge main before the gate.
