# State on the ticket

For a repo whose `.pi/settings.json` sets `pibbi.handoff.state` to `"ticket"`. The issue's `## State` section is the resume note: write no `RESUME.md`, and where a Pibbi prompt or skill says `RESUME.md`, read and write this section instead. A session that crashes never reaches its last step, so the section is right at every moment, not only at a stop.

```markdown
## State

- **Branch:** `123-short-slug`
- **PR:** #130 (draft)
- **Done:** what works, with the commit
- **Next:** the one step to take now
- **Open decisions:** what is undecided, and who decides
- **needs-human:** what a person must do
```

- **Update it at every change of state**: started, pushed, PR opened, merged, a decision, a blocker. Leave out a line that has nothing to say.
- **Push the branch before you name it**, and before you write that a commit is done.
- **`needs-human`** is there only while a person must act.
- **One current truth.** Replace what is no longer so. Comments are the history.
- **A subagent's work counts.** Whoever dispatched it pushes its branch and updates the ticket when it reports.
- **A spec** has its own section on the spec issue, with one line per ticket beside the lines above; each ticket keeps its own too.

Edit only the section: read the body right before (`forge issue view <n> --json body -q .body`), replace the text from `## State` to the next `## ` heading or the end, and write it back with `forge issue edit <n> --body-file <file>`. No such section yet → add it at the end.

Check it with Pibbi's `scripts/ticket-state.ts check <n> -R <repo>`, run in the worktree: it is silent when someone else could go on from the ticket, else it says what is missing.
