---
description: "Break a plan, spec or conversation into tracer-bullet tickets with blocking edges, published to the configured tracker."
argument-hint: "[context]"
---

Use the `to-tickets` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi overrides:

- **Trusted breakdown, no approval, when the source is a published spec.** The spec is where the user reviews. When the input is a spec already on the tracker, skip the skill's "Quiz the user" step: do not present the breakdown, ask for approval or open an editor; publish it straight away. Any other source (a plan, a conversation, an unpublished draft) gets one ask-user question before publishing: _Publish_ or _Cancel_, with the ticket titles one line each.
- **Keep the tickets out of the feed.** Never print ticket bodies or the full breakdown in a reply. The final reply lists the published tickets one line each: title, link and what blocks it.
