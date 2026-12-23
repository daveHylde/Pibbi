# Issue tracker: Gitea

Issues and specs for this repo live as Gitea issues. Use the `forge` CLI for all operations: it takes `gh`'s commands and options and runs them on Gitea through the machine's `tea` login. A command or option it does not cover there fails and says so.

## Conventions

- **Create an issue**: `forge issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `forge issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `forge issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `forge issue create --parent <spec> ...`, or `forge issue edit <spec> --add-sub-issue <ticket>` afterwards; `--remove-sub-issue <ticket>` undoes it. Gitea has no sub-issues: the ticket carries the line `Part of #<spec>` and the spec depends on it, and `forge` writes both.
- **List a parent's sub-issues**: `forge issue view <spec> --json subIssues,subIssuesSummary` (`completed` of `total` are closed).
- **Blocking**: Gitea's own issue dependencies. Add an edge with `forge issue create --blocked-by <n>,<n> ...` or `forge issue edit <child> --add-blocked-by <blocker>`; `--remove-blocked-by <blocker>` takes it off. A spec's own tickets are not among its blockers. A ticket is unblocked when every blocker is closed.
- **Count open blockers**: `forge issue view <n> --json blockedBy --jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'` (0 means startable).
- **Comment on an issue**: `forge issue comment <number> --body "..."`
- **Apply / remove labels**: `forge issue edit <number> --add-label "..."` / `--remove-label "..."`. A label has to exist: `forge label create <name>`.
- **Close**: post the explanation with `forge issue comment <number> --body "..."`, then `forge issue close <number>`. Gitea refuses to close an issue with open dependencies: close a spec's tickets before the spec.

`forge` picks the repo from the git remote, so run it inside a clone.

File issues only into the user's own repo. Never file into `mattpocock/skills` (the repo these skills come from) unless the user owns it. Before the first `forge issue create` of a session, check the target with `git remote get-url origin` and confirm it with the user if it is not their repo.

## Priority

Priority is at most one of the labels `priority:urgent`, `priority:high`, `priority:medium` and `priority:low`; unset means unranked. Create the ones the repo lacks: `forge label create priority:urgent` (likewise `priority:high`, `priority:medium`, `priority:low`).

- **Set** it: `forge issue edit <number> --add-label priority:high`. `forge` takes the old one off.
- **Unset** it: `forge issue edit <number> --remove-label <the one it has>`.
- **Read** it (empty output: unset): `forge issue view <number> --json labels --jq '[.labels[].name | select(startswith("priority:"))][0]'`.
- **List a level**: `forge issue list --label priority:high --limit 500 --json number,title`.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `forge pr` equivalents:

- **Read a PR**: `forge pr view <number> --json number,title,body,author,labels,comments`, and `forge pr diff <number>` for the diff.
- **List external PRs for triage**: `forge pr list --state open --limit 500 --json number,title,author,labels,isCrossRepository,headRefName --jq '.[] | select(.isCrossRepository or .headRefName == "") | {number, title, author: .author.login, labels: [.labels[].name]}'`. Gitea does not say how an author is associated with the repo, so external means a PR from a fork, or one pushed without a branch (AGit, `refs/for/…`): a collaborator's PR of either kind is listed too.
- **Comment / label / close**: `forge pr comment`, `forge pr edit --add-label`/`--remove-label`, `forge pr close`.

Gitea shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `forge pr view 42` and fall back to `forge issue view 42`.

## When a skill says "publish to the issue tracker"

Create a Gitea issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `forge issue create --label wayfinder:map`.
- **Child ticket**: a sub-issue of the map (see **Make an issue a sub-issue of a parent**). Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: see **Blocking** under Conventions.
- **Frontier query**: list the map's open sub-issues, `forge issue view <map> --json subIssues --jq '.subIssues.nodes[] | select(.state == "OPEN") | .number'`; read each with `forge issue view <n> --json assignees,blockedBy`; the first with no assignee and no open blocker wins.
- **Claim**: `forge issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: `forge issue comment <n> --body "<answer>"`, then `forge issue close <n>`, then add a context pointer (gist + link) under the map's `## Decisions so far` heading.
