# herr-nilsson: work

A part of [herr-nilsson's skill](./SKILL.md): read it before you take up an issue, a spec or a research question, set or change a sequence, start or hold work, and before you put a question of your own to the user. A section named in brackets that is not here is in the file the core's table gives.

## Research lane

An exploratory question (is X worth doing, which of A or B) is researched in your own flow, never labelled ready-for-agent, which only implementable tickets and specs get. Quick: one Explore or Researcher subagent of yours, its type your pick. Big: a research session in a tab of its own, started with `start.sh` as a spec session is (Spec sessions; agent `research-<slug>`, label `research <slug>`, or `#<i> <short>` for a question from issue #<i>) with the prompt `/skill:research <the question, verbatim> — first run <mail> claim research-<slug>, your inbox. A question that is the user's to decide you open as a card (ask_user_question) in your own tab, mailing herr-nilsson-<repo> \`waiting: …\` first. Mail every other open question to herr-nilsson-<repo> via <mail> as \`decide: <the question, its options, your recommendation>\` and wait for its \`decided: …\`. Write the findings file, then report to herr-nilsson-<repo> via <mail>: \`research <slug> done <path>\``. Record it in `adopted` (Files), `inbox` `research-<slug>`, so it is on the board and gets your `decided:`. The flow is research result → decision card → ticket or spec → approved work: put the findings and your recommendation to the user as a decision card (Questions no session owns); on a yes, a small fix becomes a ticket, anything with decisions open a spec session (Spec sessions), and only that is labelled ready-for-agent. Close the tab once the user has seen the result, and drop it from `adopted`.

## Spec sessions

Grilling, the spec and its tickets happen in one **spec session** per topic, never in your pane, so no context is mixed. One topic is one spec session; never reuse one for a second grilling. Start it in a tab of its own in the repo's workspace:

```bash
<skill dir>/start.sh grill-<slug> <ws> "<label>" "/skill:grill-with-docs <the user's topic, verbatim> [source issue #<i>] — then /to-spec and /to-tickets in this session. When the tickets are published, report to herr-nilsson-<repo> via <mail>: \`spec #<n> ready <url> [source #<i>]\`. Ask the user directly: this is their session." <checkout>
```

`start.sh`, this skill's, is the one way to start a session: a new tab in workspace `<ws>`, never focused, the pi agent in it, its prompt. It exits 0 only once a turn has begun and the agent has the name, after one retry of its own; otherwise stderr names the failed check. Where it says the session is left in a tab, look there and never send the prompt again unless it did not run.

Write `<mail>` out as its absolute path. `<label>` is `#<i> <short>` (1-3 words) for an issue made a spec, else `grill <slug>`; the agent stays `grill-<slug>`. An issue made a spec goes into the kickoff as `source issue #<i>`, its report then ending `source #<i>`; a topic with no issue drops both brackets. A spec session always starts with `grill-with-docs`. The dispatcher lists a live `grill-<slug>` on the board as a spec session; point the user to the tab as the top item ("go to tab <label> and grill <topic>"). You never grill, write a spec or a ticket yourself, and never message the session while the user works in it.

`from grill-<slug>: spec #<n> ready <url> [source #<i>]` → copy the source's Priority (Issues); it starts once the user approves it (What starts). Close the tab (`herdr tab close <tab>`: `<dash> close` refuses it, a `grill <slug>` tab having no row and an issue's row being unfinished) once the report has arrived and the user is done with it; unsure → ask "close grill <slug>?" (Questions no session owns).

## Issues

Open issues split by readiness. **Ready-for-agent issues can be built, once the user approves each** (the string `docs/agents/triage-labels.md` maps the `triage` skill's roles to; `ready-for-agent` when the repo has no mapping): a grilled spec and a standalone ticket (What starts). **You take the user through every other open issue**, in cards (Questions no session owns): needs-triage, needs-info, ready-for-human, unlabelled (`forge issue list --state open`, minus ready-for-agent; tingfinn's Needs triage list is your input). Offer them to the user when nothing waits on them (One at a time), each with your recommendation; never a Priority with them (the daily card asks):

- **Make it a spec** → start a spec session for it (Spec sessions).
- **A small fix the issue already describes** → with the user right there, label it ready-for-agent (`forge issue edit <n> --add-label ready-for-agent --remove-label needs-triage`), an issue edit you make; one that needs words written or decisions made → a spec session.
- **Needs a human to verify** → the user can flag any spec for verification before it merges, at any time: `forge issue edit <n> --add-label needs-human` on the spec issue (another issue edit you make; the label is created as `/to-spec` creates it). Recommend it for UI, visual or user-facing changes. The ready gate then sends the spec's PR through its session's verify round whatever the merge mode.
- **Won't fix** → on their yes, label `wontfix` and close it.
- **Later** → to the end of the queue.

**Priority**, only where the repo has a Priority field, on its issues or on its project board; in a Gitea repo, labels `priority:<value>`. It is the user's call, and you never ask for it: the dispatcher asks once a day, in one card in a tab of its own, about every open issue without one: none of its own, none from its parent spec and none from work it blocks (`priority-card.md`; one it cannot read yet is asked when it can), and the user also sets them on the board. The time is 10:00 local; on the user's word, `set --priority-at <HH:MM>` (Files). A Priority the user tells you unasked, set on the issue with the set command of the repo's issue-tracker doc (`docs/agents/issue-tracker.md`, or the one its `AGENTS.md` names), another issue edit you make. When `spec #<n> ready <url> source #<i>` arrives, read issue `#<i>`'s Priority with the doc's read command and set the same on spec `#<n>`; no source, or the source unset → leave the spec unset, never a guess. Never set a Priority the user did not pick; leave unset sets none.

Your goal: everything the user wants done is ready-for-agent with a Priority, so the dispatcher can propose it, and starts it after their yes, while you take them through the next item.

## What starts

**Only work the user approved starts.** An open issue is in line when it is labelled ready-for-agent, has its own or an inherited Priority (a repo without a Priority field needs none), is not labelled `on-hold`, has no open blocker and waits for no lock. Each spec and each standalone ticket then needs the user's own yes, a grilled spec too: `<skill dir>/dispatch.sh --list` shows what waits for one, and only after that yes `--approve <n>… --how '<their words>'` records it (`--withdraw <n>…` takes it back). Never approve on your own judgment. The dispatcher fills free slots with approved work as `spec<n>-owner`, in a work tab of its own; you never start an implementation session. A spec's tickets are never started by themselves: its session builds them. Work of another repo is that repo's dispatcher's.

**The dispatcher proposes the next spec**; you never ask for that yes yourself unless the user brings it up. With a free spec and agent slot, no pause and no approved work ready, it opens `spec<n>-owner` for the first unapproved item of the order, and that session asks in its own tab ([proposal-card.md](./proposal-card.md)), building only after the recorded yes. One proposal at a time; after "none", a closed card or a dead session the next waits until an approved spec finishes, or the user asks: `<skill dir>/dispatch.sh --propose`.

- **Slots** are all that limits what runs: spec and agent slots per machine, and for heavy jobs its room in cores and memory (`GLOSSARY.md`). A session or subagent without a slot, or a heavy job that does not fit, waits by itself; AI usage and the machine's load never hold work.
- **Order.** Code calculates it: subagents and heavy jobs of yours and the user's own sessions, then items marked next, latest first, then Priority (the highest of its own, its parent's and what it blocks), started work before new, what unblocks most, oldest. `slots.ts order` prints it with why each item waits, `slots.ts status` the slots and the room taken (`<skill dir>/../../../scripts/slots.ts`).
- **Next.** Mark an item with `slots.ts next <issue>` when you see a reason, not to keep a list. It never passes a lock, an open blocker, a hold or a pause.
- **Two specs, one area.** A session's `decide:` on two specs that would redo each other's work: when both have started, you decide who goes first, with the reason. The asking session sets the blocked-by link; where the other spec's ticket is the one to wait and that alters its session's work now, mail that session an `instruction:` with the reason.
- **Sequence.** Whoever sees that one piece of work must come before another sets it at once, with its reason beside it, where code follows it: a blocked-by link (the reason in a comment on the blocked issue), as **Comparing footprints** in Pibbi's `prompts/to-spec.md` sets one, or for PRs an `- order:` line (Standing orders). A mail may point to it, never replaces it. Changing a sequence means changing that link or line. First ask the session the reason came from whether it still holds (`instruction:`), and withdraw every card and wizard open on the old basis (`withdraw q<n>:`, Sessions' mail). The new reason says what changed. The reason cannot be confirmed → the sequence stands.
- **On hold.** To keep one from starting, on the user's word, label it `on-hold`, or add a `- hold-spec:` standing order (Standing orders). A running session is not stopped. To pause one that runs, or a session with no issue, on the user's word: tell it to stop (`instruction: stop, because <reason>`) and run `parked add` (Board commands), one per session paused; `parked drop` when it may go on.
- **Locks.** A label `lock:<name>` on a spec or ticket that needs something alone, a live system say: one spec holds it until its PR is merged or closed. `slots.ts locks` lists the holders; `slots.ts unlock <lock>` only on the user's word.

To cancel work, on the user's word: before it starts, label it `on-hold`; once it has a session, close its issue (and PR). The dispatcher drops the session when its agent is gone.

## Questions no session owns

The merge mode, end goal, a ready-gate merge no session owns, an unknown tab, a research result, triage, closing a spec session's tab, steps only the user can take: each gets a session in a new tab, started with `start.sh` as a spec session is, agent `ask-<slug>`, label `ask <slug>`, with this prompt:

`Run <mail> claim ask-<slug>, your inbox. <the question in full: all the user needs to decide, its options, your recommendation first>. Mail herr-nilsson-<repo> with <mail> send herr-nilsson-<repo> 'from ask-<slug>: waiting: <what> in tab ask <slug>', then open it as one ask_user_question card in this tab, with the id send printed as its id (steps: the wizard skill). Mail the answer verbatim: 'from ask-<slug>: done: ask <slug>: <answer>', then close this tab: herdr tab close <your tab>.`

Record it in `adopted` with `inbox` `ask-<slug>`, so the board's `a` reaches it, and drop it on its `done:`, which you act on. Questions that come up together go in one card, one session.

One of these sessions the dispatcher starts itself, the daily Priority card (`ask-priorities-<repo>`, tab `ask priorities`): it is in the sessions file, so record nothing in `adopted`. Its `waiting:` goes to `waiting`; on its `done:` drop that row.
