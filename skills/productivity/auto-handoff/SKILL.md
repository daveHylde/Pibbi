---
name: auto-handoff
description: Move the work to a clean session in the current window when context passes 150k tokens. Use when a context-budget notice says the session is past 150k, when the user says "auto-handoff", "context is getting big" or "start fresh", or at a natural break in a long session.
---

Long sessions degrade as context grows. Handing off is the main flow; compaction at 250k is only the fallback. Past 125k, look for a natural break; past 150k, hand off as soon as the step in progress is done. The nudge repeats every 25k until you do.

**Marathon.** The user can switch this whole flow off for a session with `/marathon`: no nudges, and no compaction until the window is (nearly) full. Only the user can switch it; without it, these steps apply.

1. **Pick the moment.** Finish the step in progress (an edit with its check, a running command). Do not hand off mid-change or with a failing check you have not recorded. The new session aborts every running subagent and workflow, so wait for them (`get_subagent_result` with `wait: true`) and carry their results into the document. If you cannot wait, list what was dropped so the next session can rerun it.
2. **Don't ask.** Handing off is the default: go straight to step 3. Stay in this session only if the user has said to keep going here, or no user is present (then mention the size in the final output).
3. **Write the handoff document** with the `handoff` skill's rules: save to `$TMPDIR` (else `/tmp`), reference specs, plans, issues, commits and diffs by path or URL instead of copying them, list suggested skills, redact secrets, and state the next concrete step and any open user decisions. When the repo's `AGENTS.md` defines resume notes (e.g. `docs/wip/<branch>/RESUME.md`), update and commit them first and point the handoff document at them.
4. **Switch.** Call `handoff_session` with the document's absolute path and a one-line focus. It replaces this session after your response, so write nothing after the call. Without that tool, tell the user to run `/handoff-to <path>`.
