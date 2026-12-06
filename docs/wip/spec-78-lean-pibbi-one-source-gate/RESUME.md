# RESUME — spec/78-lean-pibbi-one-source-gate

- Spec: https://github.com/daveHylde/Pibbi/issues/78 (tickets #79–#86 + #88, no blocking edges)
- Integration worktree: ~/repos/Pibbi.spec-78-lean-pibbi-one-source-gate
- Ticket worktrees: ~/repos/Pibbi.<ticket-n>-<slug>, branches `<ticket-n>-<slug>` off the integration branch

## Tickets

| # | State |
|---|-------|
| 88 to-tickets self-lint | merged (2.15.0), carries fix/spec-tickets-quiet |
| 86 handoff doc path | merged (2.7.0); config keys posted on Jobbi #2404 |
| 79 skill index + doctor | merged incl. Amendment 2 (2.18.0) |
| 80 one web fetch | merged (2.9.0) |
| 82 core-rules absorbs global rules | merged (2.8.0); dotfiles 64d9db9 pushed |
| 83 verify gate on any diff | merged incl. Amendments 1+2 (2.17.0) |
| 85 /pibbi prune | merged (2.11.0). Real-machine orphan listing only after ~2026-12-20 (ready-for-human) |
| 81 strip Claude awareness | merged (2.14.0); dotfiles 0c9e68b, 7dbaa07. After release + pi update: remove switch-off check in dotfiles claude-bridge index.ts |
| 84 usage stats | merged incl. Amendment 2 (2.16.0) |

## Decisions

- Each ticket keeps its own version bump + CHANGELOG section (docs/RELEASE.md). Merger renumbers on conflict: ticket section goes on top with next minor above integration tip.
- #81, #82 commit to ~/dotfiles directly on main (dotfiles exemption).
- Draft PR #87 open, closing #78 and #79–#86.
- #82 agent: new `human-steps` rule; full generic rules copied into ~/.claude/CLAUDE.md; dropped "implementing is main-thread", `wt merge` note, "use matching skill" to fit 4 KB.
- #86 agent: keys `pibbi.handoff.path` / `pibbi.handoff.kickoff` in repo `.pi/settings.json`.

## Next step

Code review (Standards + Spec) running vs origin/main f78543c; then one fixer implementer, file ready-for-human issue, mark PR #87 ready, delete this file, remove ticket worktrees.

Human checks to file: /pibbi doctor + startup line live (failed pi-memory-consolidate unit); web_enable/web_search with host config; LightReviewer agent loads; real task_done round; stats subagent session file + Enter-recorded commands; prune dry run after ~2026-12-20; /to-tickets dry run on scratch spec; after release + pi update: pi --list-models claude-bridge, other hosts npm ci per dotfiles PENDING.md, then drop switch-off check in dotfiles claude-bridge index.ts; live Pi prompt with slimmed AGENTS.md.

- Amendment follow-ups reuse the original ticket branch/worktree, merge tip first.
- #83 gate diff = task snapshot, not fork point (user approved deviation from spec, 2026-12-06).

- Before marking #87 ready: merge origin/main (PR #91 = fix/spec-tickets-quiet v2.6.5) into spec branch; CHANGELOG/version → next after tip. #88 already carries that branch's content.
- #89, #90 out of scope; #86 must not contradict them.
- Dotfiles: pull --rebase before any commit (c234b2f from coordinating session).
- Review fixes: branch 78-review-fixes (list /tmp/spec78-review-fixes.md), in flight.
- Item 11 added: doctor warns on disabled core rule with no AGENTS.md copy (coordinator reported 64d9db9 regression; fixed in dotfiles main by coordinator).

## Open decisions

None.
