# Spec #356: workers compact instead of handing off

Spec: https://github.com/daveHylde/Pibbi/issues/356 (its body is ticket one; sub-issues #451, #432, #458).
Worktree: /home/david/repos/Pibbi.spec-356-workers-compact, branch `spec/356-workers-compact`.
Owner: herdr agent `spec356-owner`, started by the dispatcher for herr-nilsson-pibbi.

## State

- In progress: #356 (implementer started)
- In progress: #451 (diagnosing the cause, no fix yet)
- Todo: #432 (after #356)
- Out of scope: #458 stays open, David has to be grilled on it (herr-nilsson, 2026-12-22)

## Decisions

- After a compaction a worker is reminded to re-read its kickoff's skill, standing orders and RESUME.md: the handoff used to do that.

## Next

Merge #356, then #432, then #451 once its cause is known. The PR must not close #458. Keep the nilsson-inbox.ts edit small; merge main in after PRs #476 (#437) and #471 (#463) land, and check #491 too.
