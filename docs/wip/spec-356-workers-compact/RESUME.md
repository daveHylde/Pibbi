# Spec #356: workers compact instead of handing off

Resumed 2026-12-22 evening: build through merge overnight. No cards to David: `decide:` mails to herr-nilsson-pibbi. Main merged in with #437, #497, #498.

Spec: https://github.com/daveHylde/Pibbi/issues/356 (its body is ticket one; sub-issues #451, #432, #458).
Worktree: /home/david/repos/Pibbi.spec-356-workers-compact, branch `spec/356-workers-compact`.
Owner: herdr agent `spec356-owner`, started by the dispatcher for herr-nilsson-pibbi.

## State

- In progress: #356 (second implementer started from the committed failing tests)
- In progress: #451 (cause found, bridge fix filed as daveHylde/dotfiles#7; Pibbi part not built yet)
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
- #432: on the default branch each session's handoff note gets its own file name; on a work branch the path stays, and a note there with uncommitted content is committed before it is replaced.
- #451, decided by herr-nilsson: Pibbi only, the bridge is not touched. `enable_tools` tells the agent to end its turn if the tool is missing. My addition, or an unattended session would just stop: when a run settles in a session with a UI (not after Esc, nothing queued) and a group enabled in that run had none of its tools called, slim.ts sends one prompt that the tools are ready. Close #451 only if a live test shows a session getting past the missing tool; else leave it open pointing at dotfiles#7.

## Orders from herr-nilsson, 2026-12-22 night

- The verify gate can pass without reviewing the branch when tickets landed by fast-forward or merge (#517). Before the ready gate, compare what its reviewers were given with `git diff --shortstat origin/main...HEAD`. "No changes" or a smaller diff counts as not reviewed: start the reviewers by hand on the whole diff and fix what they find.
- Load is high: outside `heavy`, run only the changed test files, one run at a time, with `--test-concurrency=2`. Full runs only through `heavy`. Every ticket brief says so.
- verify_gate runs the full tests outside `heavy`: hold one heavy slot while it runs (`heavy sleep 1800 &`, keep the PID, end it after).
- Skip a repeat gate round when the full check passed through `heavy` on that commit: CI plus one reviewer on the changes since the last review is enough.

## Next

Implementer finishes #356 on its branch, then #432, then #451. The PR must not close #458. Keep the nilsson-inbox.ts edit small; merge main in again after PR #471 (#463) lands.
