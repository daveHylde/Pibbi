---
name: kickoff
description: "End a planning session by starting implementation of its published spec or ticket in a fresh session: in this window or a new herdr tab."
disable-model-invocation: true
---

**User input:** whenever you need anything from the user (a question, decision, choice, confirmation, approval or feedback), ask through the `ask_user_question` tool (`AskUserQuestion` in Claude Code), never in prose. Batch up to 4 questions per call, one per decision, recommended option first and marked "(Recommended)".

Planning ends here; implementation starts in a fresh session. This session prepares a worktree and a `RESUME.md`, then launches the fresh session. It writes no implementation code.

## 1. Find the artifact

The **artifact** is the spec or ticket this planning session produced, already published to the issue tracker (a GitHub issue, or a ticket file under the repo's `specs/` tracker). Confirm it exists (`gh issue view <n>` or the file). The user may name it as an argument; otherwise take it from the conversation.

No published artifact → stop and tell the user to run `/to-spec` or `/to-tickets` first. Kickoff never writes the plan itself.

The artifact sets the **next command** the fresh session runs:

- A ticket → `/implement <ref>`.
- A spec with a ticket graph → `/implement-spec <ref>`.

## 2. Create the worktree

Branch name, no confirmation (`<slug>`: kebab-case of the artifact title, ≤5 words):

- Spec → `spec/<n>-<slug>` from `origin/main` (the `spec-branch` skill's name, so `/implement-spec` finds it).
- Ticket of a spec → `<n>-<slug>` from `origin/spec/<spec-n>-…` if that branch exists, else `origin/main`.
- Standalone ticket → `<n>-<slug>` from `origin/main`.

`git fetch origin`, then `wt switch --no-cd --create <branch> --base <base> --yes`, and wait for its hooks to finish. Read the worktree path from the output (or `git worktree list`). If the branch already exists, report it and stop: the work was already kicked off.

## 3. Write and commit RESUME.md

At `<worktree>/docs/wip/<branch with / → ->/RESUME.md`:

```markdown
# <branch>

- Issue: <url or ticket path> (<spec|ticket>) — the source of truth for scope.
- Worktree: <absolute worktree path>; work only there.
- State: not started; kicked off from a planning session on <YYYY-MM-DD>.
- Next step: run `<next command>`.
- Open decisions: <decisions from planning that the issue lacks, else "none">.

Update this file at every stopping point; delete it in the commit that finishes the work.
```

Commit it on the branch: `git -C <worktree> add docs/wip && git -C <worktree> commit -m "docs: kickoff #<n>"`. Leave it unpushed; the fresh session pushes when it ships.

## 4. Launch the fresh session

The **kickoff prompt**: `Read <absolute RESUME.md path> and continue the work it describes.`

The **mode** is where the fresh session starts. Inside herdr (`HERDR_ENV=1`), ask every time: _New herdr tab (Recommended)_ or _This window_. Outside herdr there is only one mode, so skip the question.

- **New herdr tab** (the agent kind matches this session: `pi` when `PI_CODING_AGENT` is set, `claude` when `CLAUDECODE` is set):

  ```bash
  pane=$(herdr tab create --cwd "<worktree>" --label "<branch>" --no-focus | jq -r .result.root_pane.pane_id)
  herdr agent start "kickoff-<n>" --kind <pi|claude> --pane "$pane"
  herdr agent prompt "kickoff-<n>" "<kickoff prompt>"
  ```

  This session stays open for more planning.

- **This window** (pi): call `handoff_session`, with the RESUME.md path and focus `<next command>`.

Claude Code has no in-window handoff, so it offers only the herdr tab; outside herdr it prints the kickoff prompt for the user to paste after `/clear`.

Done when the fresh session has received the kickoff prompt (or the user has it to paste). Report in one line: the branch, the worktree path and where the session started.
