---
description: "Turn the current conversation into a spec and publish it to the project issue tracker: no interview, just synthesis of what you've already discussed."
argument-hint: "[context]"
---

Use the `to-spec` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds:

- **Test plan.** Write the seams you sketch and check with the user, and the spec's Testing Decisions, as a test plan. Per seam, one `Tested through: <public interface> (existing|new seam; what is faked)` line, then the scenarios tested there. Each scenario is a test name, `given …, when …, then …`, with one line under it: what it proves, why it matters, how it fits the feature. List the critical paths the user agrees to, not every test: `tdd` still finds edge cases one test at a time. Keep the template's prior-art line.
- **Editor review.** In place of publishing straight away, write the spec to a temp markdown file and open it in the user's editor in a new terminal window, which blocks until closed: `xdg-terminal-exec sh -c '${VISUAL:-${EDITOR:-vi}} "$1"' _ <file> >/dev/null 2>&1` (else `$TERMINAL -e`; background it if foreground calls are capped). No display → give the user the path. Re-read the file: the user's edits win. Ask: _Publish_, _Edit again_ (reopen), or _Cancel_. Publish the file exactly.
- **Needs a human to verify?** Before publishing, ask the user whether a human must verify the result before it merges; recommend yes for any UI, visual or user-facing behaviour change. Yes → once published, add the flag label `needs-human` to the spec issue (`gh issue edit <n> --add-label needs-human`; the repo's own name for it when `docs/agents/triage-labels.md` has a Flag labels table), creating it when the repo lacks it: `gh label create needs-human --color FBCA04 --description "Agents implement; a human verifies before merge"`. It is not a triage role: it sits beside `ready-for-agent`. A spec labelled `needs-human` is never merged until the user approves it in a verify wizard.
- **Locks.** Where the work touches a live system, or something another open spec changes, suggest a named lock before publishing: the label `lock:<name>`, named after that thing, reusing one the repo has (`gh label list --search lock:`). One for all the work goes on the spec; else name it in Implementation Decisions with the work that needs it, and label those of the tickets `to-tickets` writes. Create a missing label: `gh label create lock:<name>`.
- **Priority stays unset.** Where the repo's issue-tracker doc declares a Priority field, set none on the spec, nor on the tickets `to-tickets` writes from it: Priority is the user's call, which the dispatcher's daily card asks for.
- **Keep the spec out of the feed.** Never print the spec body, before or after publishing: the editor is where the user reads it. The final reply names the spec: title and link only.
