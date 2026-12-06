# RESUME — spec/78-lean-pibbi-one-source-gate

- Spec: https://github.com/daveHylde/Pibbi/issues/78 (tickets #79–#86, no blocking edges)
- Integration worktree: ~/repos/Pibbi.spec-78-lean-pibbi-one-source-gate
- Ticket worktrees: ~/repos/Pibbi.<ticket-n>-<slug>, branches `<ticket-n>-<slug>` off the integration branch

## Tickets

| # | State |
|---|-------|
| 86 handoff doc path | merged (2.7.0); config keys posted on Jobbi #2404 |
| 79 skill index + doctor | in flight (wave 1) |
| 80 one web fetch | done, merging. Leftover: dotfiles pibbi-host.json web group lists dropped tools |
| 82 core-rules absorbs global rules | merged (2.8.0); dotfiles 64d9db9 pushed |
| 83 verify gate on any diff | done, merging. Verdicts via `conclude()` for #84 |
| 85 /pibbi prune | done, merging. Real-machine orphan listing only after ~2026-12-20 (ready-for-human) |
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

- #83 gate diff = task snapshot, not fork point (user approved deviation from spec, 2026-12-06).

## Open decisions

None.
