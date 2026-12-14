---
description: "Implement the result of /to-spec and /to-tickets in code."
argument-hint: "<spec>"
---

Use the `implement-spec` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds:

- **Published spec only.** Work from a published spec with its tickets. No spec → stop; tell the user to run `/to-spec`. No tickets → `/to-tickets`.
- **Integration branch.** `spec/<n>-<slug>` (spec issue number, title in kebab-case, ≤5 words) from `origin/main`, in its own worktree. Each ticket gets `<ticket-n>-<slug>` in its own worktree, based on the integration branch.
- **Exists → resume.** Branch or worktree exists → read its `RESUME.md`, check which tickets are already merged, and pick up at the frontier. Never recreate it.
- **RESUME.md.** Keep `docs/wip/<branch, / → ->/RESUME.md` in the integration worktree: spec link, worktree path, tickets done and in flight, next step, open decisions. Update it at every stop; delete it in the finishing commit.
- **Red check, committed.** Every implementer prompt says to commit the failing check before the change that makes it pass. For manifests and config, that check is an invariant test in the repo's own suite, never a throwaway script or a hand-run validator.
- **One review, at the end.** In place of the skill's `code-review` step, call `verify_gate` on the integration worktree once every ticket is merged. Fix its findings in one fresh implementer, then call `verify_gate` again, which reruns only the checks. Where the skill posts the code review's reports on the PR, post the gate's report instead.
