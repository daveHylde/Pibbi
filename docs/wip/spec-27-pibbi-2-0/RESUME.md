# RESUME — spec #27 integration

- Spec: https://github.com/daveHylde/Pibbi/issues/27 (spec file `docs/specs/pibbi-2.0.md`)
- Integration branch: `spec/pibbi-2.0` locally, pushed as `origin/spec/27-pibbi-2-0`
- Worktree: /home/david/repos/Pibbi.spec-pibbi-2.0
- Base 2.0 work already built (commits da1be71..ceb26e6).

## Tickets
| # | Title | State |
|---|---|---|
| 38 | U3: absorb slim (settings-driven lists, sync via PR) | merged |
| 42 | A1 context7-mcp skill | merged |
| 43 | A2 vendor pi-opencode-go-rotation | merged |
| 44 | A3 anthropic-account indicator | merged |
| 45 | A4 jev + wizard (+A5 agents ext:jev) | merged |
| 47 | mark lines bold lead, dimmed detail | merged (3bf1b8b) |

All independent. Ticket worktrees: `../Pibbi.<ticket-branch>` via `wt`.

## Next step
Create #47 worktree + implementer, then code-review on integration, then mark PR #46 ready, then dotfiles cleanup per spec.

## Open decisions
- None.

## Session 2026-12-03
- main (1.13.1) merged into spec branch. Conflict: context-nudge. Decision: main's 1.11.0 version wins (extensions/context-nudge.ts + context-nudge-lib.ts, 100k soft / 175k firm); spec's context-nudge/ dir removed.
- docs/specs/pibbi-2.0.md line ~70 still describes the old context-nudge/ (125k/150k): fix when spec is closed.
- Next: code-review on spec branch vs main, fix findings in one fresh implementer, mark PR #46 ready.
