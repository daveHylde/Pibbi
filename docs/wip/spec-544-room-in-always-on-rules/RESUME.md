# Spec 544 (lone ticket)

- Issue: https://github.com/daveHylde/Pibbi/issues/544
- Integration worktree: /home/david/repos/Pibbi.spec-544-room-in-always-on-rules
- Ticket worktree: /home/david/repos/Pibbi.544-room-in-always-on-rules (branch `544-room-in-always-on-rules`, local, no changes)
- Paused 2026-12-23 by herr-nilsson (i731273: far fewer sessions at once). Start nothing until he mails spec544-owner.
- No PR, no subagent or job running. No code written yet, only the plan below.

## State

- Paused: #544 (planned, no files changed)

## Plan (limits stay as they are, no rule is dropped or weakened)

1. `extensions/core-rules.ts`: 5957 of 6000 B. Target 5600; the implementer guesses (not measured) that this may cost meaning, then stop at what is honest. Order: what is said twice, what the ask-user schema already says (`vendor/rpiv-ask-user-question/tool/types.ts`), shorter wording.
   - Found, about 150 B: "Head cards `Q<n>`" and "question holds its full body" (schema); "tickets go to `Implementer`" and "open reading goes to Explore or Researcher" (said twice); "never a resumed fork" (covered by "fresh, non-fork").
   - Pins: `test/core-rules.test.ts`, and the dedupe list in `test/slim-compose.test.ts` (expects `Q<n>` twice).
   - Leave the retro-notes body (shared with Clibbi), ids, tags, markers and the usage-limit message. Compare old and new sentence by sentence.
2. `skills/pibbi/herr-nilsson/SKILL.md`: 16366 of 16384 B. Target 15400, by moving text, not condensing.
   - To `mail.md`: the how-to of the "From the rollout" bullet and "Before a Pibbi update by hand" in Peers (about 740 B). To `work.md`: the `slots.ts next` sentence. Table rows in "The parts" must point there; fix references both ways.
   - Pins: `test/prompts.test.ts` lines 1164 and 1278. Branch `582-blocked-and-pending-icons` also edits this file.
3. `AGENTS.md`, a **Byte limits** bullet: a ticket adding text to either file uses the room left and rewords no rule it does not concern; too little room → a ticket of its own makes it first, and a spec with several such tickets blocks the others on it. Both size assertions get a failure message with size, limit and that pointer.
4. CHANGELOG Unreleased entry with an honest `Verified by`.

Failing check committed first; no permanent test for the freed room, since it is there to be used.

## Next step

Once told to go on: read the standing orders, merge `origin/main`, re-measure both files, dispatch a fresh `Implementer` on the ticket worktree with this plan. Then merge, `verify_gate`, PR, ready gate.
