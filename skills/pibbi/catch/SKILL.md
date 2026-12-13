---
name: catch
description: "Throw loose ideas, bugs and wishes at me; on your word we cluster them, grill each theme, and publish specs and tickets."
argument-hint: "[first items]"
disable-model-invocation: true
---

**User input:** whenever you need anything from the user (a question, decision, choice, confirmation, approval or feedback), ask through the `ask_user_question` tool, never in prose. Batch up to 12 questions per call, one per decision, recommended option first and marked "(Recommended)". Each card holds everything needed to decide (background, choices and reasoning in its question and option descriptions); your message needs none of it.

A session in three phases: **catch** everything the user throws, **cluster** it into themes, then **grill** and publish each kept theme. Items live in the conversation only.

## 1. Catch

Each message the user sends is one or more **items** (an idea, bug, wish, complaint, half-thought). Number them in order across the session and reply to each with a one-line **ack**: `#3 caught: <the item in your own words>`. The ack is the whole reply, so the user keeps throwing; analysis, opinions and design questions wait for the grill.

- **Ambiguous item** (you could plausibly read it two ways): one `ask_user_question` with your best reading as the recommended option, then ack it as settled.
- **Item touching code or docs**: dispatch a background Explore agent for the facts the grill will need (where it lives, current behaviour). Keep its findings out of the acks; they feed the grill.
- **Correction or addition to an earlier item**: fold it into that item and ack with its number.

Stay in this phase until the user gives the **trigger**: "grill", "done", "that's all" or a similar clear signal to move on. Ending the catch is the user's call alone.

## 2. Cluster

Group every caught item into **themes**: items that would ship as one spec. An item fitting nowhere is its own theme. Show the themes as a numbered list, each with its item numbers and a one-line goal, then ask (multiSelect) which themes to keep. Unkept themes are dropped.

Done when every item sits in exactly one theme and the user has picked the kept ones.

## 3. Grill and publish, one theme at a time

For each kept theme, in the order the user prefers (ask if more than one):

1. **Grill** it: read `~/.agents/skills/grilling/SKILL.md` and follow it, scoped to this theme's items, using the Explore findings as facts.
2. **Spec**: read `~/.agents/skills/to-spec/SKILL.md` and follow it for this theme.
3. **Tickets**: read `~/.agents/skills/to-tickets/SKILL.md` and follow it, breaking that spec into tickets.

Done when every kept theme has a published spec and its tickets. Close with one line per theme: the spec link and its ticket links.
