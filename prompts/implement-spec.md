---
description: "Implement the result of /to-spec and /to-tickets in code."
argument-hint: "[context]"
---

Use the `implement-spec` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds, before the skill's first step:

- **Published spec only.** Work from a spec published to the issue tracker, with its tickets. No spec → stop and tell the user to run `/to-spec`; no tickets → `/to-tickets`.
- **Integration branch.** `spec/<n>-<slug>` (`<n>`: the spec's issue number; `<slug>`: its title in kebab-case, ≤5 words) from `origin/main`, in its own worktree (`wt switch --create <branch> --base origin/main` when `wt` is installed, else `git worktree add`). Each ticket's branch is `<ticket-n>-<slug>`, based on the integration branch, in its own worktree.
- **Exists → resume.** If the integration branch or its worktree already exists, continue it: read its `RESUME.md`, check which tickets are already merged, and pick up at the frontier. Never restart or recreate it.
- **RESUME.md.** Keep `docs/wip/<branch, / → ->/RESUME.md` in the integration worktree: spec link, worktree path, tickets done and in flight, next step, open decisions. Update it at every stopping point; delete it in the commit that finishes the work.
- **Implementers are subagents of this session.** Each ticket goes to one fresh `general-purpose` subagent run in the background, with no model or thinking override, so it is a twin of this session. Never open herdr tabs, new sessions or other agent processes for tickets. This session owns them: it tracks the frontier, answers their questions (`steer_subagent`), reviews each result, gets it merged (the skill's step 5) and starts the next. It writes no ticket code itself; a fix goes back to the ticket's implementer (`resume`) or, after the final review, to one fresh implementer.
- **The brief is pointers.** Ticket and spec links, the exploration notes dir, the integration branch, and the ticket's branch and worktree path. Add nothing the ticket already says. When an implementer has to ask or guess, the ticket was underspecified: fix the ticket on the tracker, then answer.
- **Implementers delegate too.** Inside its ticket an implementer may run its own Explore, Researcher, Diagnoser and reviewer subagents for exploration, docs and verification. It runs the repo's checks and one `CombinedReviewer` on its diff before reporting. Its report: ≤12 lines with branch, head commit, checks run and open questions.
