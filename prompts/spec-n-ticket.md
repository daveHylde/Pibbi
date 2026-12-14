---
description: "Run /to-spec, then /to-tickets on the published spec. One command when the spec is the only review gate."
argument-hint: "[context]"
---

Run Pibbi's `/to-spec`, then Matt's `to-tickets` skill, on this conversation. The template is `<to-spec skill dir>/../../../prompts/to-spec.md`; the skill is `<to-spec skill dir>/../to-tickets/SKILL.md`. Read each when its step starts and follow it in full.

1. Read `prompts/to-spec.md` and follow it, its `Context:` being: $ARGUMENTS
2. On _Cancel_ at its editor review, stop: nothing was published; do not run to-tickets.
3. On _Publish_, read `to-tickets/SKILL.md` and follow it with the published spec issue as the source.
   Each ticket's acceptance criteria name the behaviour to prove, never the test layer: the implementer picks the lowest layer that proves it.
   Under them, each ticket copies the spec's test-plan scenarios it covers, verbatim, with their `Tested through:` line.

Final reply: to-spec's spec line, then to-tickets' ticket lines.
