---
description: "Turn the current conversation into a spec and publish it to the project issue tracker: no interview, just synthesis of what you've already discussed."
argument-hint: "[context]"
---

Use the `to-spec` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds, in place of publishing straight away:

- **Editor review.** Write the spec to a temp markdown file and open it in the user's editor in a new terminal window, which blocks until closed: `xdg-terminal-exec sh -c '${VISUAL:-${EDITOR:-vi}} "$1"' _ <file> >/dev/null 2>&1` (else `$TERMINAL -e`; background it if foreground calls are capped). No display → give the user the path. Re-read the file: the user's edits win. Ask: _Publish_, _Edit again_ (reopen), or _Cancel_. Publish the file exactly.
- **Keep the spec out of the feed.** Never print the spec body, before or after publishing: the editor is where the user reads it. The final reply names the spec: title and link only.
