---
description: "Turn the current conversation into a spec and publish it to the project issue tracker: no interview, just synthesis of what you've already discussed."
argument-hint: "[context]"
---

Use the `to-spec` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds:

- **Test plan.** Write the seams you sketch and check with the user, and the spec's Testing Decisions, as a test plan. Per seam, one `Tested through: <public interface> (existing|new seam; what is faked)` line, then the scenarios tested there. Each scenario is a test name, `given …, when …, then …`, with one line under it: what it proves, why it matters, how it fits the feature. List the critical paths the user agrees to, not every test: `tdd` still finds edge cases one test at a time. Keep the template's prior-art line.
- **Editor review.** In place of publishing straight away, write the spec to a temp markdown file and open it in the user's editor in a new terminal window, which blocks until closed: `xdg-terminal-exec sh -c '${VISUAL:-${EDITOR:-vi}} "$1"' _ <file> >/dev/null 2>&1` (else `$TERMINAL -e`; background it if foreground calls are capped). No display → give the user the path. Re-read the file: the user's edits win. Ask: _Publish_, _Edit again_ (reopen), or _Cancel_. Publish the file exactly.
- **Keep the spec out of the feed.** Never print the spec body, before or after publishing: the editor is where the user reads it. The final reply names the spec: title and link only.
