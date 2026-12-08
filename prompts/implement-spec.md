---
description: "Implement the result of /to-spec and /to-tickets in code."
argument-hint: "<spec> [subagents|window]"
---

Use the `implement-spec` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds, before the skill's first step:

- **Published spec only.** Work from a spec published to the issue tracker, with its tickets. No spec → stop and tell the user to run `/to-spec`; no tickets → `/to-tickets`.
- **Mode: `subagents`, `window` or `owner`.** Take it from the arguments; `owner` is only ever set by the **New window** launch below. Outside herdr (`HERDR_ENV` is not `1`) it is always `subagents`. Inside herdr with neither word given, ask once: _Subagents_ (recommended: this session owns the spec and runs each ticket in a subagent) or _New window_ (a new herdr workspace holds a spec-owner agent and one tab per ticket).
- **New window** (`window`). Launch it and stop; this session implements nothing:
  1. If `herdr workspace list` already has a `spec #<n> …` workspace, focus it (`herdr workspace focus`), say so and stop.
  2. `herdr workspace create --cwd <repo root> --label "spec #<n> <slug>" --focus`; from the result take `.result.tab.tab_id` and `.result.root_pane.pane_id`.
  3. `herdr tab rename <tab> owner`.
  4. `herdr agent start spec<n>-owner --kind pi --pane <pane> -- "/implement-spec <n> owner"`.
  5. Reply with the workspace label and end the turn.
- **Integration branch.** `spec/<n>-<slug>` (`<n>`: the spec's issue number; `<slug>`: its title in kebab-case, ≤5 words) from `origin/main`, in its own worktree (`wt switch --create <branch> --base origin/main` when `wt` is installed, else `git worktree add`). Each ticket's branch is `<ticket-n>-<slug>`, based on the integration branch, in its own worktree.
- **Exists → resume.** If the integration branch or its worktree already exists, continue it: read its `RESUME.md`, check which tickets are already merged, and pick up at the frontier. Never restart or recreate it.
- **RESUME.md.** Keep `docs/wip/<branch, / → ->/RESUME.md` in the integration worktree: spec link, worktree path, tickets done and in flight, next step, open decisions. Update it at every stopping point; delete it in the commit that finishes the work.
- **`subagents` mode: implementers are subagents of this session.** Each ticket goes to one fresh `general-purpose` subagent run in the background, with no model or thinking override, so it is a twin of this session. Never open herdr tabs, new sessions or other agent processes for tickets in this mode. This session owns them: it tracks the frontier, answers their questions (`steer_subagent`), reviews each result, gets it merged (the skill's step 5) and starts the next. It writes no ticket code itself; a fix goes back to the ticket's implementer (`resume`) or, after the final review, to one fresh implementer.
- **`owner` mode: this session is the spec owner, tickets run in tabs of its workspace.** The owner does what `subagents` mode does, with a Pi agent in a tab instead of a subagent, and keeps the workspace to this spec alone:
  - Push the integration branch first, so `/implement` bases each ticket on it.
  - Per ready ticket, at most six at once: `herdr tab create --workspace "$HERDR_WORKSPACE_ID" --cwd <repo root> --label "#<t> <slug>"`, then `herdr agent start spec<n>-t<t> --kind pi --pane <its root pane> -- "/implement <t> — when finished, run: herdr agent prompt spec<n>-owner 'ticket #<t> done on <branch>'"`. Blocked tickets get no tab until they are ready.
  - That report wakes the owner; between reports, end the turn rather than poll. On waking, check `herdr agent list`: a `blocked` tab waits on the user, so name it in the reply. A finished ticket: confirm its branch passes the repo's checks, send fixes back to it with `herdr agent prompt`, then merge it into the integration branch, push, close its tab (`herdr tab close`) and open the tickets it unblocked.
  - The final review's fixes run in one more tab, labelled `review fixes`. When the work is finished, every ticket tab is closed and the owner tab is left for the user.
  - Resume: match the workspace's open tabs (`herdr tab list --workspace "$HERDR_WORKSPACE_ID"`) against `RESUME.md` before opening new ones.
- **The brief is pointers** (`subagents` mode). Ticket and spec links, the exploration notes dir, the integration branch, and the ticket's branch and worktree path. Add nothing the ticket already says. When an implementer has to ask or guess, the ticket was underspecified: fix the ticket on the tracker, then answer.
- **Implementers delegate too** (`subagents` mode). Inside its ticket an implementer may run its own Explore, Researcher, Diagnoser and reviewer subagents for exploration, docs and verification. It runs the repo's checks before reporting, and no reviewer: the spec gets one review, at the end. Its report: ≤12 lines with branch, head commit, checks run and open questions.
- **One review, at the end.** In place of the skill's step 7 `code-review`, call `verify_gate` on the integration worktree once every ticket is merged: the spec's only LLM review round. Fix its findings in one fresh implementer, then call `verify_gate` again, which re-runs only the checks.
