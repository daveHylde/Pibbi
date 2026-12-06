# RESUME — spec/78-lean-pibbi-one-source-gate

- Spec: https://github.com/daveHylde/Pibbi/issues/78 (tickets #79–#86, no blocking edges)
- Integration worktree: ~/repos/Pibbi.spec-78-lean-pibbi-one-source-gate
- Ticket worktrees: ~/repos/Pibbi.<ticket-n>-<slug>, branches `<ticket-n>-<slug>` off the integration branch

## Tickets

| # | State |
|---|-------|
| 86 handoff doc path | merged (2.7.0); config keys posted on Jobbi #2404 |
| 79 skill index + doctor | in flight (wave 1) |
| 80 one web fetch | in flight (wave 1) |
| 82 core-rules absorbs global rules | done, merging; dotfiles 64d9db9 pushed |
| 83 verify gate on any diff | in flight (wave 1) |
| 85 /pibbi prune | in flight (wave 1) |
| 81 strip Claude awareness | queued — after 79 + 82 merge (broad text edits overlap) |
| 84 usage stats | queued — after 83 merges (gate verdict counts) |

## Decisions

- Each ticket keeps its own version bump + CHANGELOG section (docs/RELEASE.md). Merger renumbers on conflict: ticket section goes on top with next minor above integration tip.
- #81, #82 commit to ~/dotfiles directly on main (dotfiles exemption).
- Draft PR #87 open, closing #78 and #79–#86.
- #82 agent: new `human-steps` rule; full generic rules copied into ~/.claude/CLAUDE.md; dropped "implementing is main-thread", `wt merge` note, "use matching skill" to fit 4 KB.
- #86 agent: keys `pibbi.handoff.path` / `pibbi.handoff.kickoff` in repo `.pi/settings.json`.

## Next step

Merge wave-1 tickets as they finish; then launch #81 and #84.

## Open decisions

None.
