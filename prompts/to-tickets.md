---
description: "Break a plan, spec or conversation into tracer-bullet tickets with blocking edges, published to the configured tracker."
argument-hint: "[context]"
---

Use the `to-tickets` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi overrides:

- **Trusted breakdown, no approval.** Skip the skill's "Quiz the user" step: do not present the breakdown, ask for approval or open an editor. The spec is where the user reviews; once it exists, publish the breakdown straight away.
- **Keep the tickets out of the feed.** Never print ticket bodies or the full breakdown in a reply. The final reply lists the published tickets one line each: title, link and what blocks it.
