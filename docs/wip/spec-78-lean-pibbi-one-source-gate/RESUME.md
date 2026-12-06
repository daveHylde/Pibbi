# RESUME — spec/78-lean-pibbi-one-source-gate

- Spec: https://github.com/daveHylde/Pibbi/issues/78 (tickets #79–#86, no blocking edges)
- Integration worktree: ~/repos/Pibbi.spec-78-lean-pibbi-one-source-gate
- Ticket worktrees: ~/repos/Pibbi.<ticket-n>-<slug>, branches `<ticket-n>-<slug>` off the integration branch

## Tickets

| # | State |
|---|-------|
| 86 handoff doc path | merged (2.7.0); config keys posted on Jobbi #2404 |
| 79 skill index + doctor | merged (2.12.0) |
| 80 one web fetch | merged (2.9.0) |
| 82 core-rules absorbs global rules | merged (2.8.0); dotfiles 64d9db9 pushed |
| 83 verify gate on any diff | merged (2.10.0) |
| 85 /pibbi prune | merged (2.11.0). Real-machine orphan listing only after ~2026-12-20 (ready-for-human) |
| 81 strip Claude awareness | in flight (wave 2; also moves bridge to dotfiles, fixes pibbi-host.json web group) |
| 84 usage stats | in flight (wave 2) |

## Decisions

- Each ticket keeps its own version bump + CHANGELOG section (docs/RELEASE.md). Merger renumbers on conflict: ticket section goes on top with next minor above integration tip.
- #81, #82 commit to ~/dotfiles directly on main (dotfiles exemption).
- Draft PR #87 open, closing #78 and #79–#86.
- #82 agent: new `human-steps` rule; full generic rules copied into ~/.claude/CLAUDE.md; dropped "implementing is main-thread", `wt merge` note, "use matching skill" to fit 4 KB.
- #86 agent: keys `pibbi.handoff.path` / `pibbi.handoff.kickoff` in repo `.pi/settings.json`.

## Next step

Merge #81 and #84; then code-review the integration branch, fix in one implementer, file ready-for-human issues, mark PR #87 ready, delete this file.

- #83 gate diff = task snapshot, not fork point (user approved deviation from spec, 2026-12-06).

## Open decisions

None.
