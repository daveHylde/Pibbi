---
description: "Move issues and external PRs through a state machine of triage roles, categorise, verify, grill if needed, and write agent-ready briefs."
argument-hint: "[request]"
---

Use the `triage` skill: read its `SKILL.md` and follow it. Request: $ARGUMENTS

Pibbi adds:

- **Category as issue type.** Where the repo's issue-tracker doc maps a category role to an issue type (an Issue types table, such as `bug` → `Bug`, `enhancement` → `Feature`), that role is the type: set it with `forge issue edit <n> --type <type>` and apply no category label. A type the doc gives work with no category role (such as `Task` for a chore) is that work's category. A role without a mapped type stays a label.
- **Locks.** Where an agent-ready issue touches a live system, or something another open spec changes, suggest the label `lock:<name>` for it, named after that thing, reusing one the repo has (`forge label list --search lock:`).
