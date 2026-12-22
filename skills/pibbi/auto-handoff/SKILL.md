---
name: auto-handoff
description: "Move work to a clean session. Use once /to-tickets has published tickets, or on 'auto-handoff' or 'start fresh'."
---

Hand off at the move from planning to implementation: once `/to-tickets` has published, the next step is the kickoff `/implement-spec <n>`, a lone ticket included (`/implement` is internal to it). Also hand off when the user asks or after three failed attempts at one bug. Anything else compacts on its own.

1. **Pick the moment.** Finish the step in progress, with its check. The new session kills running subagents and workflows: wait for them (`get_subagent_result`, `wait: true`) and carry their results over, or list what was dropped.
2. **Don't ask.** Handing off is the default. Stay only if the user said to keep going here; with no user present, name the kickoff in the output instead.
<<<<<<< HEAD
3. **Write the document** to `$TMPDIR` (else `/tmp`). Reference specs, issues, commits and diffs by path or URL, never copy them. List suggested skills, redact secrets, and state the next concrete step and any open user decisions. If the repo's `.pi/settings.json` sets `pibbi.handoff.path`, `handoff_session` copies it there and commits it (on the default branch: to this session's own file beside that path, uncommitted): write it as the repo's resume notes. An implementation session reporting to herr-nilsson (its kickoff says `started by the dispatcher for herr-nilsson-<repo>` or `started by herr-nilsson-<repo>`): keep that kickoff line verbatim in the brief and start the focus with its `started by …` phrase, so Pibbi's inbox extension still knows the successor for one.
=======
3. **Write the document** to `$TMPDIR` (else `/tmp`). Reference specs, issues, commits and diffs by path or URL, never copy them. List suggested skills, each with the absolute path of its `SKILL.md`, redact secrets, and state the next concrete step and any open user decisions. If the repo's `.pi/settings.json` sets `pibbi.handoff.path`, `handoff_session` moves it there and commits it: write it as the repo's resume notes. An implementation session reporting to herr-nilsson (its kickoff says `started by the dispatcher for herr-nilsson-<repo>` or `started by herr-nilsson-<repo>`): keep that kickoff line verbatim in the brief and start the focus with its `started by …` phrase, so Pibbi's inbox extension still knows the successor for one.
>>>>>>> origin/main
4. **Switch.** Call `handoff_session` with the document's absolute path and a one-line focus. It replaces this session, so write nothing after it. No such tool: tell the user to run `/handoff-to <path>`.
