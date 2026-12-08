---
description: "Implement a piece of work based on a spec or set of tickets."
argument-hint: "[context]"
---

Use the `implement` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds, before the skill's first step:

- **Main thread implements.** This session writes the ticket's code itself; subagents only explore, research and verify. (`/implement-spec` is the command that hands tickets to subagents.)
- **Published ticket only.** Work from a ticket published to the issue tracker (an issue, or a ticket file). None → stop and tell the user to run `/to-spec` or `/to-tickets`.
- **Own worktree.** Branch `<n>-<slug>` (`<slug>`: the ticket title in kebab-case, ≤5 words), in its own worktree (`wt switch --create <branch> --base <base>` when `wt` is installed, else `git worktree add`). Base: the parent spec's branch `origin/spec/<spec-n>-…` when the ticket has a parent spec and that branch exists, else `origin/main`. "Current branch" in the skill means this branch.
- **Exists → resume.** If the branch or worktree already exists, continue it: read its `RESUME.md` and pick up at its next step. Never restart or recreate it.
- **RESUME.md.** Keep `docs/wip/<branch, / → ->/RESUME.md` in the worktree: issue link, worktree path, state, next step, open decisions. Update it at every stopping point; delete it in the commit that finishes the work.
