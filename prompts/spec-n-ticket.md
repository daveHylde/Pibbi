---
description: "Run /to-spec, then /to-tickets on the published spec. One command when the spec is the only review gate."
argument-hint: "[context]"
---

Run Pibbi's `/to-spec` and then `/to-tickets`, in order, on this conversation. Both templates live in Pibbi's `prompts/` directory, three levels above the `to-spec` skill's `SKILL.md` (`<to-spec skill dir>/../../../prompts/<name>.md`). Read each one when its step starts and follow it in full, with `$ARGUMENTS` in its body replaced as given below.

1. Read `prompts/to-spec.md` and follow it, with this context: $ARGUMENTS
2. On _Cancel_ at its editor review, stop and report that nothing was published; do not run to-tickets.
3. After _Publish_, read `prompts/to-tickets.md` and follow it, with the published spec issue (its number or URL) as the source.

The final reply has to-spec's spec line, then to-tickets' ticket lines.
