---
description: "Implement the result of /to-spec and /to-tickets in code."
argument-hint: "<spec>"
---

Use the `implement-spec` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds:

- **Published spec only.** Work from a spec published to the issue tracker, with its tickets. No spec → stop and tell the user to run `/to-spec`; no tickets → `/to-tickets`.
- **Integration branch.** `spec/<n>-<slug>` (`<n>`: the spec's issue number; `<slug>`: its title in kebab-case, ≤5 words) from `origin/main`, in its own worktree (`wt switch --create <branch> --base origin/main` when `wt` is installed, else `git worktree add`). Each ticket's branch is `<ticket-n>-<slug>`, based on the integration branch, in its own worktree.
- **Exists → resume.** If the integration branch or its worktree already exists, continue it: read its `RESUME.md`, check which tickets are already merged, and pick up at the frontier. Never restart or recreate it.
- **RESUME.md.** Keep `docs/wip/<branch, / → ->/RESUME.md` in the integration worktree: spec link, worktree path, tickets done and in flight, next step, open decisions. Update it at every stopping point; delete it in the commit that finishes the work.
- **Red check, committed.** Every implementer prompt says to commit the failing check before the change that makes it pass. For manifests and config, that check is an invariant test in the repo's own suite (for example a unittest that reads the files), never a throwaway script in `/tmp` or a validator run by hand.
- **One review, at the end.** In place of the skill's `code-review` step, call `verify_gate` on the integration worktree once every ticket is merged: the spec's only LLM review round. Fix its findings in one fresh implementer, then call `verify_gate` again, which re-runs only the checks. Where the skill posts the code review's reports on the PR, post the gate's report instead.
