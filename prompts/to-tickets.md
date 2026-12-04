---
description: Break a plan, spec, or the current conversation into a set of tracer-bullet tickets, each declaring its blocking edges, published to the configured tracker (edges as text in one file per ticket locally, or native blocking links on a real tracker).
argument-hint: "[context]"
---

Use the `to-tickets` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds, after the user approves the breakdown, before publishing:

- **Editor review before publishing.** Write the full approved tickets (template from the skill) to one markdown file in a temp directory, all in the same file, each under its own `#` heading, separated by `---`. Open it in the user's editor inside a new terminal window, which waits until the window closes and suits terminal and window editors alike: `xdg-terminal-exec sh -c '${VISUAL:-${EDITOR:-vi}} "$1"' _ <file> >/dev/null 2>&1` (else `$TERMINAL -e` the same way; editing takes minutes, so run it in the background if foreground commands are capped). No terminal can open (SSH, no display) → give the user the path. Re-read the file: the user's edits win, titles and blocking edges included. Then ask through the ask-user tool: _Publish_, _Edit again_ (reopen), or _Cancel_. Publish exactly the file's content.
- **Show what was published.** End the final reply with every published ticket in full: title and link, then the body rendered as markdown.
