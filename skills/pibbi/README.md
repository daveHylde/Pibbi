# Pibbi

Pibbi's own skills, kept apart from Matt Pocock's vendored suites so refreshing his snapshot never touches them.

## User-invoked

Reachable only when you type them (`disable-model-invocation: true`).

- **[shippediduda](./shippediduda/SKILL.md)**: Ship it: ready PR, green checks, feedback handled, squash-merge — or a named blocker. Modes: green|auto|draft|cleanup.
- **[catch](./catch/SKILL.md)**: Throw loose ideas, bugs and wishes at me; on your word we cluster them, grill each theme, and publish specs and tickets.
- **[herr-nilsson](./herr-nilsson/SKILL.md)**: Turn this session into `herr-nilsson-<repo>`, your PA for one repo, your way into it and its only orchestrator. It starts tingfinn, the repo's work board, beside it, which runs the merge train and the dispatcher (which also adds open issues to the project board and asks for missing Priorities in one daily card). It does no work itself: a topic that needs a spec gets its own spec session (`grill <slug>`, one grilling each, where you grill, write the spec and tickets directly, reporting back to herr-nilsson); when there is room for a new spec, the best next one is proposed in its own session, with an analysis and alternatives, and you answer one card there; a spec you grilled starts only once you approve it: once it is labelled ready-for-agent, has a Priority (where the repo's issues have that field) and your yes, the dispatcher, in its turn in the work order and with a free slot, starts an implementation session for it in a work tab of its own (`/implement-spec`, one subagent per ticket), which reports straight to herr-nilsson and owns its PR through the ready gate, the merge and cleanup. Every open issue not yet `ready-for-agent` it takes you through until it is, never asking you for a Priority (the dispatcher's daily card does); it settles what sessions escalate short of an executive decision, rolls agents you start yourself into reporting to it, and takes you through what needs you one item at a time, each with its recommendation and the one action needed; when nothing waits on you, it offers you triage in one card. It tells you only what has CEO value. tingfinn, not herr-nilsson, sends you the notifications. Sessions and code message it through its inbox (`mail.sh`, read by the `nilsson-inbox` extension), never by typing into its input field. Its skill is a short core plus parts read when needed, and `pages.sh` keeps its ledger and standing orders to 8 KB each, with the rest in an archive.

## Model-invoked

Model- or user-reachable (rich trigger phrasing so the model can reach for them).

- **[spin-up-local](./spin-up-local/SKILL.md)**: Run the current branch locally for the user to test (deps, backends, frontend). Use on spin up, start or run locally.
- **[stop-local](./stop-local/SKILL.md)**: Tear down what spin-up-local started, keeping data. Use when asked to stop, tear down or shut down the local run.
- **[spec-branch](./spec-branch/SKILL.md)**: Deliver a spec as one squash-merged PR, tickets committed to its integration branch. Use for spec tickets or branches.
- **[auto-handoff](./auto-handoff/SKILL.md)**: Move work to a clean session. Use once /to-tickets has published tickets, or on 'auto-handoff' or 'start fresh'.
- **[merge-train](./merge-train/SKILL.md)**: Land several PRs in one repo one at a time when main requires up-to-date branches and has no merge queue. Use when queueing, levelling or overseeing PRs to auto-merge.
