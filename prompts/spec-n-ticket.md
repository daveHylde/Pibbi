---
description: "Run /to-spec, then /to-tickets on the published spec. One command when the spec is the only review gate."
argument-hint: "[context]"
---

Run Pibbi's `/to-spec` and then Matt's `to-tickets` skill, in order, on this conversation. The `/to-spec` template lives in Pibbi's `prompts/` directory, three levels above the `to-spec` skill's directory (`<to-spec skill dir>/../../../prompts/to-spec.md`); the `to-tickets` skill sits next to it (`<to-spec skill dir>/../to-tickets/SKILL.md`). Read each one when its step starts and follow it in full.

1. Read `prompts/to-spec.md` and follow it, with its `Context:` value replaced by: $ARGUMENTS
2. On _Cancel_ at its editor review, stop and report that nothing was published; do not run to-tickets.
3. After _Publish_, read `to-tickets/SKILL.md` and follow it, with the published spec issue (its number or URL) as the source.
   Each ticket's acceptance criteria name the behaviour to prove, never the test layer (unit, integration): the implementer picks the lowest layer that proves it.

The final reply has to-spec's spec line, then to-tickets' ticket lines.
