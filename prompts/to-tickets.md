---
description: "Break a plan, spec or conversation into tracer-bullet tickets with blocking edges, published to the configured tracker."
argument-hint: "[context]"
---

Use the `to-tickets` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi overrides:

- **Trusted breakdown, no approval, when the source is a published spec.** The spec is where the user reviews. When the input is a spec already on the tracker, skip the skill's "Quiz the user" step: do not present the breakdown, ask for approval or open an editor; self-lint the breakdown and publish it straight away. Any other source (a plan, a conversation, an unpublished draft) gets one ask-user question before publishing: _Publish_ or _Cancel_, with the ticket titles one line each.
- **Self-lint before publishing.** Check the draft breakdown and fix every failure without asking the user, then re-check; only then publish. The five checks:
  1. Every ticket has acceptance criteria.
  2. Blocking edges reference real tickets in this breakdown and are acyclic.
  3. Every user story in the spec is covered by some ticket; for an uncovered story, add a ticket or fix an existing one to cover it.
  4. No ticket is obviously larger than one context window (heuristic: many unrelated files, several independent behaviours, or more criteria than one session can verify); split it.
  5. Every ticket is self-sufficient: `/implement-spec` hands it to one fresh subagent that sees only the ticket and its spec link. It states the spec decisions and constraints it depends on, and how to verify it, so that subagent never has to ask.
- **Keep the tickets out of the feed.** Never print ticket bodies or the full breakdown in a reply. The final reply lists the published tickets one line each: title, link and what blocks it.
