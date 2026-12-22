# Spec #356: workers compact instead of handing off

**PAUSED 2026-12-22 by herr-nilsson (David: high priority first). Start and merge nothing until herr-nilsson mails "resume".**

Spec: https://github.com/daveHylde/Pibbi/issues/356 (its body is ticket one; sub-issues #451, #432, #458).
Worktree: /home/david/repos/Pibbi.spec-356-workers-compact, branch `spec/356-workers-compact`.
Owner: herdr agent `spec356-owner`, started by the dispatcher for herr-nilsson-pibbi.

## State

- In progress: #356 (paused: failing tests committed, no production code or docs yet)
- In progress: #451 (paused: cause found, no fix started)
- Todo: #432 (after #356)
- Out of scope: #458 stays open, David has to be grilled on it; timer facts are in a comment there

## #356: where it stopped

Branch `356-compact-not-handoff`, worktree /home/david/repos/Pibbi.356-compact-not-handoff, wip commit 358f207.

- Tests run on nilsson-inbox, prompts and dispatch: 118 pass, 6 fail. Four match the missing change. Not explained yet: "idle claimed pane is never woken", and prompts' "compacts instead of handing off". Typecheck and check:diff not run.
- Left: `nilsson-inbox.ts` (remove the 130k watch, add the after-compaction reminder), texts in README (also the headless line near 804), context-nudge header, implement-spec, auto-handoff, dispatch.sh kickoff; CHANGELOG; merge this branch's tip; full checks.
- Remove the ticket-subagent half of the 130k sentence too: headless subagents already compacted at about 150k here (tokensBefore 153754). That comes from `compaction.reserveTokens` in ~/.pi/agent/settings.json, not from context-nudge, which skips headless sessions.

## #451: cause (Diagnoser, about 97% confident)

The claude-bridge freezes its tool list when a query starts, and one query lasts the whole pi run, so a tool enabled mid-run is callable only after the next prompt or mail.

- Bridge source, `~/.pi/agent/extensions/claude-bridge/bridge/src/`: `index.ts:2040` builds the MCP server once per query, `index.ts:1885-1900` ignores updated tools, `mcp-server.ts:140` declares no `listChanged`.
- First call after enabling, all groups: no new prompt between, 115 failed and 25 worked; after a new prompt, 107 worked and 0 failed.
- Fix belongs in daveHylde/dotfiles (our patched bridge copy), not Pibbi: port `src/` of https://github.com/elidickinson/pi-claude-bridge/pull/264, and also run `applyPayloadHook` on the refreshed list, or slim's trims are lost mid-run. Tried in a scratch copy: 2 of 2 runs worked. Not tested: full Pibbi loaded, Opus, prompt-cache cost.
- In Pibbi, slim.ts's "usable from the next request" is wrong on this bridge until that fix.
- Workaround today: enable `session`, end the turn, call `handoff_session` after the next prompt or mail.

## Decisions

- After a compaction a worker is reminded to re-read its kickoff's skill, standing orders and RESUME.md: the handoff used to do that.

## Next, once resumed

Fresh Implementer finishes #356 on its branch, then #432, then #451. The PR must not close #458. Keep the nilsson-inbox.ts edit small; merge main in after PRs #476 (#437) and #471 (#463) land, and check #491 too.
