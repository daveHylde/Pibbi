---
description: "Implement a piece of work based on a spec or set of tickets."
argument-hint: "[context]"
---

Use the `implement` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

**Internal to `/implement-spec`.** Only an implementation session starts `/implement`, handing one ticket to a ticket subagent (the default, type `Implementer`) or a ticket session. Nothing else does: herr-nilsson, the dispatcher and spec sessions never start it; a standalone ticket goes through `/implement-spec` as a one-ticket spec. The ticket subagent is type `Implementer`, without `model`, its fix rounds too.

Pibbi adds, the first four before the skill starts:

- **Published ticket only.** Work from a published ticket (an issue or a ticket file). None → stop; tell the user to run `/to-spec` or `/to-tickets`.
- **Own worktree.** Branch `<n>-<slug>` (ticket title, kebab-case, ≤5 words) in its own worktree. Base: `origin/spec/<spec-n>-…` when the ticket has a parent spec and that branch exists, else `origin/main`. The skill's "current branch" is this one. A ticket that clearly changes code creates the worktree first. A ticket whose output is not a code change (investigation, measurement, triage): work read-only from the current checkout and create the branch and worktree at its first file change, if any. Until then the `RESUME.md` state goes in your report to whoever dispatched you, or an issue comment, not a file.
- **Exists → resume.** Branch or worktree exists → read its `RESUME.md` and continue from its next step. Never recreate it.
- **RESUME.md.** Write `docs/wip/<branch, / → ->/RESUME.md` right after creating the worktree, before anything else: a usage limit can end any session. Issue link (from `forge issue view <n> --json url`, never guessed), worktree path, state, next step, open decisions. Update it at every stop; delete it in the finishing commit.
- **Testing skill.** Before the first test, load the testing skill the repo's `AGENTS.md` names for each layer touched.
- **Core-goal findings.** A finding that the change may miss the ticket's goal (wrong device, browser, data) is fixed in the same pass if code or a test can settle it. Only a truly human check goes to a `ready-for-human` follow-up.
- **Seams.** The ticket's acceptance criteria and test-plan scenarios (the ticket's, else its parent spec's that it covers) are the pre-agreed seams the `tdd` skill asks for. Ask only about seams beyond them, proposing each in the same format: a `Tested through: <public interface>` line, then `given …, when …, then …` scenarios, each with one line on what it proves and why it matters.
- **Brief vs. ticket.** If the dispatch brief and the ticket disagree, settle which wins with whoever dispatched you before writing the first test.
- **Narrowed proposal.** Building less than the ticket proposes, or picking one of its options? settle it with whoever dispatched you before writing the first test: telling them is not settling it. Ask and wait (the user, if no one dispatched you).
- **Checks.** Where `.pi/settings.json` names `pibbi.verifyGate.targetedCheck`, run the tests of your piece while building and, before reporting done, that command with the code files you changed as its arguments, in place of the skill's full suite. The full check is the integration branch's, run through `verify_gate`.
- **One review.** Skip the skill's `code-review` step when the branch ships through `verify_gate` (`/shippediduda`): the gate runs the same review.
