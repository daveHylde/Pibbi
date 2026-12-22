# Spec #485: skill texts

- Spec: https://github.com/daveHylde/Pibbi/issues/485
- Integration branch `spec/485-skill-texts`, worktree `/home/david/repos/Pibbi.spec-485-skill-texts`
- Scope (herr-nilsson, 22 December 2026): build #343 and #358 only. #293 waits for David to say which rules move. The PR closes #343 and #358, never #293 or #485.
- Owner: herdr agent `spec485-owner`, reports to `herr-nilsson-pibbi`. Standing orders: `~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md`.

## Hard limit

Until herr-nilsson lifts it: no `pi update` or Pibbi install on this machine, and no restart of any other session, also not after the PR merges. A Jobbi session holds a production key only in memory. Merging is fine.

## Standing orders added during the run

- Before the ready gate: compare what the verify gate's reviewers were given with `git diff --shortstat origin/main...HEAD` (#517). "No changes" or a smaller diff is not a review: start the reviewers by hand on the whole diff and fix what they find.
- Outside `heavy`: only the test files you change, one run at a time, `--test-concurrency=2`. Full runs only through `heavy`. Tell ticket subagents.

## State

- Done: #343 (merged into the integration branch, check green)
- Done: #358 (merged into the integration branch, check green)
- In progress: verify gate round 1, four findings, all accepted, fix round on branch `485-gate-fixes`

## Decisions

- #343: patch every shipped skill that names the Skill tool, not only `grill-with-docs`; a test keeps the phrase out, so re-vendoring cannot bring it back.
- #358: the text goes in ADR-FORMAT.md. Pibbi has had a `docs/adr` since #476, so it gets a duplicate-number test too.

Night run from 22 December 2026: David away, questions go to herr-nilsson-pibbi as `decide:`, no cards.

Decided: `designer` ships `domain-modeling`, since its `grill-with-docs` cannot work without it (roles/designer.md and README's role table).

## Next

verify_gate, delete this file, rewrite the body of PR #507, CI, ready gate.
