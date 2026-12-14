---
name: auto-handoff
description: "Move work to a clean session. Use once /to-tickets has published tickets, or on 'auto-handoff' or 'start fresh'."
---

Handing off is for the move from planning to implementation: once `/to-tickets` has published its tickets, hand off with the kickoff `/implement-spec <n>` (the spec's issue, when it has several tickets) or `/implement <n>` (the ticket's) as the document's next step. Also hand off when the user asks, or after three failed attempts at one bug. Anything else that runs long compacts at 150k with pi-vcc; there is no context-budget notice to act on.

1. **Pick the moment.** Finish the step in progress (an edit with its check, a running command). Do not hand off mid-change or with a failing check you have not recorded. The new session aborts every running subagent and workflow, so wait for them (`get_subagent_result` with `wait: true`) and carry their results into the document. If you cannot wait, list what was dropped so the next session can rerun it.
2. **Don't ask.** Handing off is the default: go straight to step 3. Stay in this session only if the user has said to keep going here, or no user is present (then name the kickoff in the final output).
3. **Write the handoff document** with the `handoff` skill's rules: save to `$TMPDIR` (else `/tmp`), reference specs, plans, issues, commits and diffs by path or URL instead of copying them, list suggested skills, redact secrets, and state the next concrete step and any open user decisions. When the repo's `.pi/settings.json` sets `pibbi.handoff.path`, `handoff_session` moves the document there and commits it (untracked on the default branch), so write it as the repo's resume notes.
4. **Switch.** Call `handoff_session` with the document's absolute path and a one-line focus. It replaces this session after your response, so write nothing after the call. Without that tool, tell the user to run `/handoff-to <path>`.
