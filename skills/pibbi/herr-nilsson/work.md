# herr-nilsson: work

A part of [herr-nilsson's skill](./SKILL.md): read it before you take up an issue, a spec, a research question or `plan`, and before you put a question of your own to the user. A section named in brackets that is not here is in the file the core's table gives.

## Research lane

An exploratory question (is X worth doing, which of A or B) is researched in your own flow, never put on `plan`, which gets only implementable tickets and specs. Quick: one Explore or Researcher subagent of yours, its type your pick. Big: a research session in a tab of its own, started like a spec session (same `herdr tab create` and `herdr agent start`, agent `research-<slug>`, label `research <slug>`, or `#<i> <short>` for a question from issue #<i>) with the prompt `/skill:research <the question, verbatim> — first run <mail> claim research-<slug>, your inbox. A question that is the user's to decide you open as a card (ask_user_question) in your own tab, mailing herr-nilsson-<repo> \`waiting: …\` first. Mail every other open question to herr-nilsson-<repo> via <mail> as \`decide: <the question, its options, your recommendation>\` and wait for its \`decided: …\`. Write the findings file, then report to herr-nilsson-<repo> via <mail>: \`research <slug> done <path>\``. Record it in `adopted` (Files), `inbox` `research-<slug>`, so it is on the board and gets your `decided:`. The flow is research result → decision card → ticket or spec → `plan`: put the findings and your recommendation to the user as a decision card (Questions no session owns); on a yes, a small fix becomes a ticket, anything with decisions open a spec session (Spec sessions), and only that reaches `plan`. Close the tab once the user has seen the result, and drop it from `adopted`.

## Spec sessions

Grilling, the spec and its tickets happen in one **spec session** per topic, never in your pane, so no context is mixed. One topic is one spec session; never reuse one for a second grilling. Start it in a tab of its own in the repo's workspace:

```bash
pane=$(herdr tab create --workspace <ws> --cwd <checkout> --label "<label>" --no-focus | jq -r .result.root_pane.pane_id)
herdr agent start grill-<slug> --kind pi --pane "$pane" -- --mcp-project-servers allow
herdr agent prompt grill-<slug> "/skill:grill-with-docs <the user's topic, verbatim> [source issue #<i>] — then /to-spec and /to-tickets in this session. When the tickets are published, report to herr-nilsson-<repo> via <mail>: \`spec #<n> ready <url> [source #<i>]\`. Ask the user directly: this is their session."
```

Write `<mail>` out as its absolute path. `<label>` is `#<i> <short>` (1-3 words) for an issue made a spec, else `grill <slug>`; the agent stays `grill-<slug>`. An issue made a spec goes into the kickoff as `source issue #<i>`, its report then ending `source #<i>`; a topic with no issue drops both brackets. A spec session always starts with `grill-with-docs`. The dispatcher lists a live `grill-<slug>` on the board as a spec session; point the user to the tab as the top item ("go to tab <label> and grill <topic>"). You never grill, write a spec or a ticket yourself, and never message the session while the user works in it.

`from grill-<slug>: spec #<n> ready <url> [source #<i>]` → copy the source's Priority (Issues), then put it on `plan` (What starts). Close the tab (`herdr tab close <tab>`) once the report has arrived and the user is done with it; unsure → ask "close grill <slug>?" (Questions no session owns).

## Issues

Open issues split by readiness. **Ready-for-agent issues are for `plan`** (the string `docs/agents/triage-labels.md` maps the `triage` skill's roles to; `ready-for-agent` when the repo has no mapping): a grilled spec and a standalone ticket, both unasked (What starts). **You take the user through every other open issue**, in cards (Questions no session owns): needs-triage, needs-info, ready-for-human, unlabelled (`gh issue list --state open`, minus ready-for-agent; tingfinn's Needs triage list is your input). Offer them to the user when nothing waits on them (One at a time), each with your recommendation; never a Priority with them (the daily card asks):

- **Make it a spec** → start a spec session for it (Spec sessions).
- **A small fix the issue already describes** → with the user right there, label it ready-for-agent (`gh issue edit <n> --add-label ready-for-agent --remove-label needs-triage`), an issue edit you make, and put it on `plan`; one that needs words written or decisions made → a spec session.
- **Needs a human to verify** → the user can flag any spec for verification before it merges, at any time: `gh issue edit <n> --add-label needs-human` on the spec issue (another issue edit you make; the label is created as `/to-spec` creates it). Recommend it for UI, visual or user-facing changes. The ready gate then sends the spec's PR through its session's verify round whatever the merge mode.
- **Won't fix** → on their yes, label `wontfix` and close it.
- **Later** → to the end of the queue.

**Priority**, only where the repo's issues have a Priority field. It is the user's call, and you never ask for it: the dispatcher asks once a day, in one card in a tab of its own, about every open issue without one, its own or its parent spec's (`priority-card.md`), and the user also sets them on the board. The time is 10:00 local; on the user's word, `set --priority-at <HH:MM>` (Files). A Priority the user tells you unasked, set on the issue with the set command of the repo's issue-tracker doc (`docs/agents/issue-tracker.md`, or the one its `AGENTS.md` names), another issue edit you make. When `spec #<n> ready <url> source #<i>` arrives, read issue `#<i>`'s Priority with the doc's read command and set the same on spec `#<n>` before you put it on `plan`; no source, or the source unset → leave the spec unset, never a guess. You order `plan` by Priority: Urgent, High, Medium, Low, then unset, oldest issue first within a level. A spec's ticket the user put on `plan` by itself goes by the spec's Priority when it has none of its own. Each time you add or drop an item, read every item's Priority again and sort the whole list: the user also changes Priorities on the board, and the dispatcher starts the first item it can. Never set a Priority the user did not pick; leave unset sets none. **Nothing starts without a Priority**: put no ticket on `plan` that has none, its own or its parent spec's (a spec made from an issue carries the source's, copied as above); it goes to `upcoming` with `--gate 'Priority'` until the user has set one, in the daily card or on the board. The dispatcher starts no `plan` item without one, whoever put it there.

Your goal: everything the user wants done becomes ready for an agent and goes on `plan`, so the dispatcher starts it while you take the user through the next item.

## What starts

**A grilled spec starts by itself.** On `spec #<n> ready`, add it to `plan` (`plan add`, Files), as `<title> (#<n>)` with a `short` of 1-3 words, at its Priority's place (none yet → `upcoming`, Issues), and never ask whether to start it: the grilling was the user's yes. A standing order can still hold it (`- hold-spec:`, Standing orders). "Implement spec #<n>" from the user puts one on `plan` the same way. A **standalone ticket** (ready-for-agent, no parent spec) needs no permission: add it to `plan` as you find it, in Priority order too, once it has a Priority where the repo's issues have the field (Issues). The dispatcher starts each `plan` item by its last `(#<n>)`, so the title may name other issues; an item without one is never started. It does so while capacity.sh says go, the item has a Priority (Issues) and no open issue blocks it (`blocked_by`), as an implementation session `spec<n>-owner` in a work tab of its own, labelled `#<n> <short>` (the first 3 words of the title without a `short`); you never start an implementation session or check capacity yourself. `(#<n> in <owner/name>)` is a ticket of another of the user's repos, started in that repo's checkout as `spec<n>-<name>-owner` and judged by that repo's Priority, blockers and PRs. Drop an item from `plan` (`plan drop`) once its `done: spec #<n>` has arrived, or when the user cancels it. Dropping it is how you cancel its session: once that session's agent is gone, the dispatcher restarts it only while its item is on `plan` or its spec PR (`spec/<n>-…`) is open, and otherwise drops it from the sessions file.

## Questions no session owns

The merge mode, end goal, a spec start where one is still asked, a ready-gate merge no session owns, an unknown tab, a research result, triage, closing a spec session's tab, steps only the user can take: each gets a session in a new tab, started as a spec session is (`herdr tab create`, `herdr agent start`), agent `ask-<slug>`, label `ask <slug>`, with this prompt:

`Run <mail> claim ask-<slug>, your inbox. <the question in full: all the user needs to decide, its options, your recommendation first>. Mail herr-nilsson-<repo> with <mail> send herr-nilsson-<repo> 'from ask-<slug>: waiting: <what> in tab ask <slug>', then open it as one ask_user_question card in this tab (steps: the wizard skill). Mail the answer verbatim: 'from ask-<slug>: done: ask <slug>: <answer>', then close this tab: herdr tab close <your tab>.`

Record it in `adopted` with `inbox` `ask-<slug>`, so the board's `a` reaches it, and drop it on its `done:`, which you act on. Questions that come up together go in one card, one session.

One of these sessions the dispatcher starts itself, the daily Priority card (`ask-priorities-<repo>`, tab `ask priorities`): it is in the sessions file, so record nothing in `adopted`. Its `waiting:` goes to `waiting`; on its `done:` drop that row and sort `plan` again (Issues).
