---
name: catch
description: "Throw loose ideas, bugs and wishes at me; on your word we cluster them, grill each theme, and publish specs and tickets."
argument-hint: "[first items]"
disable-model-invocation: true
---

Three phases: **catch** what the user throws, **cluster** it into themes, then **grill** and publish each kept theme. Items live in the conversation only.

## 1. Catch

Every message holds one or more **items**: an idea, bug, wish, half-thought. Number them across the session and ack each in one line: `#3 caught: <the item in your own words>`. The ack is the whole reply. Opinions and design questions wait for the grill.

- **Ambiguous item**: one question, your best reading recommended, then ack it settled.
- **Item touching code or docs**: dispatch a background Explore for the facts the grill will need. Its findings stay out of the acks.
- **Correction to an earlier item**: fold it in, ack with that item's number.

Stay here until the user says "grill", "done" or similar. Ending the catch is the user's call.

## 2. Cluster

Group items into **themes**: items that would ship as one spec. An item fitting nowhere is its own theme. List the themes, each with its item numbers and a one-line goal, and ask (multi-select) which to keep.

Done when every item sits in exactly one theme and the user has picked.

## 3. Grill and publish

For each kept theme, in the user's order, read each skill's `SKILL.md` and follow it:

1. **Grill** it with the `grilling` skill, scoped to its items, the Explore findings as facts.
2. **Spec** it with the `to-spec` skill.
3. **Ticket** it with the `to-tickets` skill.

Done when every kept theme has a published spec and tickets. Close with one line per theme: spec link, ticket links.
