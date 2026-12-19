# Pibbi

Pibbi's own skills, kept apart from Matt Pocock's vendored suites so refreshing his snapshot never touches them.

## User-invoked

Reachable only when you type them (`disable-model-invocation: true`).

- **[shippediduda](./shippediduda/SKILL.md)**: Ship it: ready PR, green checks, feedback handled, squash-merge — or a named blocker. Modes: green|auto|draft|cleanup.
- **[catch](./catch/SKILL.md)**: Throw loose ideas, bugs and wishes at me; on your word we cluster them, grill each theme, and publish specs and tickets.
- **[herr-nilsson](./herr-nilsson/SKILL.md)**: Turn this session into `herr-nilsson-<repo>`, the orchestrator of one repo: the herdr agent sessions in that repo's workspace answer to it, on every machine. It does no work itself: every task runs in another session it delegates to, by default lille-gubben, its worker in the pane beside it, where you can talk to that work directly (tingfinn, the dashboard, sits below it), and it makes every call short of an executive decision, which it brings to you. It holds their goals, answers their questions, drives each to done, merges their ready PRs through the repo's merge train in the merge mode you pick at start, and turns steps only you can do into a wizard in its own tab, pings you, and carries on when it exits. When work finishes it makes sure nothing is left behind: the kid's session, worktree and tab. Kids, the merge train, wizards and the dashboard message it through its inbox (`mail.sh`, read by the `nilsson-inbox` extension), never by typing into its input field.

## Model-invoked

Model- or user-reachable (rich trigger phrasing so the model can reach for them).

- **[spin-up-local](./spin-up-local/SKILL.md)**: Run the current branch locally for the user to test (deps, backends, frontend). Use on spin up, start or run locally.
- **[stop-local](./stop-local/SKILL.md)**: Tear down what spin-up-local started, keeping data. Use when asked to stop, tear down or shut down the local run.
- **[spec-branch](./spec-branch/SKILL.md)**: Deliver a spec as one squash-merged PR, tickets committed to its integration branch. Use for spec tickets or branches.
- **[auto-handoff](./auto-handoff/SKILL.md)**: Move work to a clean session. Use once /to-tickets has published tickets, or on 'auto-handoff' or 'start fresh'.
- **[merge-train](./merge-train/SKILL.md)**: Land several PRs in one repo one at a time when main requires up-to-date branches and has no merge queue. Use when queueing, levelling or overseeing PRs to auto-merge.
