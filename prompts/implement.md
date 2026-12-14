---
description: "Implement a piece of work based on a spec or set of tickets."
argument-hint: "[context]"
---

Use the `implement` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds, the first four before the skill's first step:

- **Published ticket only.** Work from a ticket published to the issue tracker (an issue, or a ticket file). None → stop and tell the user to run `/to-spec` or `/to-tickets`.
- **Own worktree.** Branch `<n>-<slug>` (`<slug>`: the ticket title in kebab-case, ≤5 words), in its own worktree (`wt switch --create <branch> --base <base>` when `wt` is installed, else `git worktree add`). Base: the parent spec's branch `origin/spec/<spec-n>-…` when the ticket has a parent spec and that branch exists, else `origin/main`. "Current branch" in the skill means this branch.
- **Exists → resume.** If the branch or worktree already exists, continue it: read its `RESUME.md` and pick up at its next step. Never restart or recreate it.
- **RESUME.md.** Write `docs/wip/<branch, / → ->/RESUME.md` right after creating the worktree, before any other work, even when the work looks like one session: a usage limit can end the session mid-run. It holds the issue link (from `gh issue view <n> --json url`, never a guessed owner), worktree path, state, next step, open decisions. Update it at every stopping point; delete it in the commit that finishes the work.
- **Testing skill.** Before the first test, load the testing skill the repo's `AGENTS.md` names for each layer the ticket touches.
- **Core-goal findings.** A review finding that the change may miss the ticket's goal (it may not work on the target device, browser or data) is fixed in the same pass whenever code or a test can settle it. Park only a check that truly needs a human, in a `ready-for-human` follow-up.
- **Seams.** The ticket's acceptance criteria are the pre-agreed seams the `tdd` skill asks for; ask only about seams beyond them.
- **Brief vs. ticket.** If the dispatch brief and the ticket disagree, settle which wins with whoever dispatched you before writing the first test.
- **Narrowed proposal.** If you will build less than the ticket proposes, or pick one of the options it offers, settle it with whoever dispatched you before writing the first test: telling them is not settling it. Ask and wait for the answer (the user, when no one dispatched you).
- **One review.** Skip the skill's `code-review` step when the branch ships through `verify_gate` (`/shippediduda`): the gate runs the same standards and spec review.
