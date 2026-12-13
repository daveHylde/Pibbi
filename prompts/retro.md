---
description: "Conduct a retrospective on a coding session."
argument-hint: "[context]"
---

Use the `retro` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds, alongside the skill's candidates:

- **Measured context load**, for its **Tool economy** candidate. Pibbi's script lives in its `scripts/` directory, three levels above the `retro` skill's directory: run `node --experimental-strip-types <retro skill dir>/../../../scripts/context-report.ts <session.jsonl>` (or `--cwd <repo> --last 3`). It prints the start context, jumps of 5k+ tokens with their causes, the largest tool results and compactions. Context and jump totals are real tokens from request usage; tool-result and cause sizes are characters, since usage is recorded per request only.
- **Repeated reviewer findings.** Read `pibbi-stats.jsonl` in the agent dir (`$PI_CODING_AGENT_DIR`, default `~/.pi/agent`). Each line is JSON; the `"kind": "findings"` lines are verify-gate rounds whose reviewers found problems: `name` is the repo, `findings` lists `{reviewer, text}`, `ts` dates it. Take the current repo's lines (all repos when the session spans several), and group findings that describe the same mistake across two or more gate runs (same kind of problem, not the same wording or line number). A group repeated within one run is not a repeat. A finding whose text is the reviewer's own timeout or throttle report (`(<Reviewer> timed out after …)`, a rate or usage limit) is not a code mistake: when it repeats, propose raising the reviewer budget or splitting the diffs, never a check.
- **A check per repeat, not a rule.** For each group, propose one deterministic check that would have caught every finding in it: a lint rule, a test, or a script wired into the repo's check command (`pibbi.verifyGate.check` in `.pi/settings.json`) or CI. Show the group (repo, reviewer, count, two or three finding texts, first and last date) and the check, with where it goes. Only when no check could catch it, say so and propose the coding-standards line instead.
- No findings lines, or no group repeats: say so in one line and go on.
