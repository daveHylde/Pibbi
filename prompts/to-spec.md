---
description: "Turn the current conversation into a spec and publish it to the project issue tracker: no interview, just synthesis of what you've already discussed."
argument-hint: "[context]"
---

Use the `to-spec` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds, in place of publishing straight after writing the spec:

- **Editor review before publishing.** Write the spec to one markdown file in a temp directory. Open it in the user's editor inside a new terminal window, which waits until the window closes and suits terminal and window editors alike: `xdg-terminal-exec sh -c '${VISUAL:-${EDITOR:-vi}} "$1"' _ <file> >/dev/null 2>&1` (else `$TERMINAL -e` the same way; editing takes minutes, so run it in the background if foreground commands are capped). No terminal can open (SSH, no display) → give the user the path. Re-read the file: the user's edits win. Then ask through the ask-user tool: _Publish_, _Edit again_ (reopen), or _Cancel_. Publish exactly the file's content.
- **Keep the spec out of the feed.** Never print the spec body in a reply or question, before or after publishing; the editor is where the user reads it. The final reply names the published spec: title and link only.
