---
description: "Implement the result of /to-spec and /to-tickets in code."
argument-hint: "<spec>"
---

Use the `implement-spec` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds:

- **Published spec only.** Work from a published spec with its tickets, or a lone ticket (below). No spec → stop; tell the user to run `/to-spec`. No tickets → `/to-tickets`.
- **A lone ticket.** Given a published ticket with no parent spec, treat it as a one-ticket spec: the ticket is the spec and its only ticket, the integration branch is `spec/<n>-<slug>` with `<n>` the ticket's number.
- **Integration branch.** `spec/<n>-<slug>` (spec issue number, title in kebab-case, ≤5 words) from `origin/main`, in its own worktree. Each ticket gets `<ticket-n>-<slug>` in its own worktree, based on the integration branch.
- **Exists → resume.** Branch or worktree exists → read its `RESUME.md`, check which tickets are already merged, and pick up at the frontier. Never recreate it.
- **RESUME.md.** Keep `docs/wip/<branch, / → ->/RESUME.md` in the integration worktree: spec link, worktree path, tickets done and in flight, next step, open decisions. Update it at every stop; delete it in the finishing commit.
- **Red check, committed.** Every implementer prompt says to commit the failing check before the change that makes it pass. For manifests and config, that check is an invariant test in the repo's own suite, never a throwaway script or a hand-run validator.
- **One review, at the end.** In place of the skill's `code-review` step, call `verify_gate` on the integration worktree once every ticket is merged. Fix its findings in one fresh implementer, then call `verify_gate` again, which reruns only the checks. Where the skill posts the code review's reports on the PR, post the gate's report instead.
- **Started by lille-gubben.** A kickoff saying `started by lille-gubben-<repo>` makes you its implementation session for this spec. You report and escalate only to it, by the mail it names (`<mail> send lille-gubben-<repo> 'from <your name>: …'`): `ready #<pr>` once the spec PR is ready (then stop watching it: lille-gubben queues it on the merge train, and a `pulled #<pr>` comes back to you), `stuck: …`, `decide: …` with the options and your recommendation, in place of every question the skill would put to the user, open decisions included, and, once lille-gubben tells you the PR merged, `cleaned #<pr>` after removing your worktrees. Never ask the user and never notify them: no ask card. Ticket subagents bring their questions back to you in their result; answer what is within the spec, pass the rest up.
- **Capacity.** Start the frontier as wide as the machine allows, not a fixed number at a time: before each new ticket subagent run lille-gubben's `capacity.sh` (Pibbi's `skills/pibbi/lille-gubben/capacity.sh`); exit 0 (`verdict: go`) → start it, then check again; exit 1 (`verdict: hold`) → wait for a running ticket to finish, then check again.
