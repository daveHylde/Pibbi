# Pibbi

Pibbi's own skills, kept apart from Matt Pocock's vendored suites so refreshing his snapshot never touches them.

## User-invoked

Reachable only when you type them (`disable-model-invocation: true`).

- **[shippediduda](./shippediduda/SKILL.md)**: Ship it: ready PR, green checks, feedback handled, squash-merge — or a named blocker. Modes: green|auto|draft|cleanup.
- **[catch](./catch/SKILL.md)**: Throw loose ideas, bugs and wishes at me; on your word we cluster them, grill each theme, and publish specs and tickets.
- **[herr-nilsson](./herr-nilsson/SKILL.md)**: Turn this session into `herr-nilsson-<repo>`, your PA for one repo and your way into it. It starts lille-gubben, head of operations, beside it and tingfinn, the repo's work board, below that. It does no work itself: your asks go to lille-gubben word for word, it settles what lille-gubben escalates short of an executive decision, and it takes you through what needs you one item at a time, each with its recommendation and the one action needed. Only it notifies you. Messages follow the org chart: you, herr-nilsson, lille-gubben, implementation sessions, their ticket subagents, nobody skipping a level. lille-gubben and tingfinn message it through its inbox (`mail.sh`, read by the `nilsson-inbox` extension), never by typing into its input field.
- **[lille-gubben](./lille-gubben/SKILL.md)**: Run by herr-nilsson in the pane beside it: one repo's head of operations, working at spec level. It checks whether anyone is already on an ask, triages and grills it into a spec and tickets (`grill-with-docs`, `/to-spec`, `/to-tickets`), sending its questions for you to herr-nilsson one at a time, and hands each ready spec to an implementation session in its own tab (`/implement-spec`, one subagent per ticket), which reports and escalates only to it. It owns the merge train in the merge mode you set, curates tingfinn's board so no PR, worktree or tab dangles, turns steps only you can do into a wizard tab, and cleans up after finished work. You may talk to it directly in its pane; it tells herr-nilsson.

## Model-invoked

Model- or user-reachable (rich trigger phrasing so the model can reach for them).

- **[spin-up-local](./spin-up-local/SKILL.md)**: Run the current branch locally for the user to test (deps, backends, frontend). Use on spin up, start or run locally.
- **[stop-local](./stop-local/SKILL.md)**: Tear down what spin-up-local started, keeping data. Use when asked to stop, tear down or shut down the local run.
- **[spec-branch](./spec-branch/SKILL.md)**: Deliver a spec as one squash-merged PR, tickets committed to its integration branch. Use for spec tickets or branches.
- **[auto-handoff](./auto-handoff/SKILL.md)**: Move work to a clean session. Use once /to-tickets has published tickets, or on 'auto-handoff' or 'start fresh'.
- **[merge-train](./merge-train/SKILL.md)**: Land several PRs in one repo one at a time when main requires up-to-date branches and has no merge queue. Use when queueing, levelling or overseeing PRs to auto-merge.
