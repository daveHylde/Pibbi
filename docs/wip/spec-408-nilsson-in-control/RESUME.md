# Spec #408: Nilsson in control

- Spec: https://github.com/daveHylde/Pibbi/issues/408 (tickets #409-#419 and #422-#426, sub-issues)
- Background plan: `~/.pi/agent/herr-nilsson/plan-nilsson-control-2026-12-22.md`
- Branch `spec/408-nilsson-in-control`, worktree `/home/david/repos/Pibbi.spec-408-nilsson-in-control`

## Kickoff

David's yes, 22 December 2026: merge when checks pass; no verify round, no `needs-human` label. The owner session
runs `/implement-spec 408`, owns the PR through merge and cleanup, settles what falls inside the spec and asks David
in its own tab only for what is his. No herr-nilsson runs for Pibbi: mail nobody. After the merge, never restart
tingfinn or herr-nilsson: open a `ready-for-human` issue with the install and restart steps, taking over what is still
open in #399.

## Rules for every ticket

- Two tickets at a time where they edit different files and `capacity.sh --ticket` says go, else one; each branch `<n>-<slug>` starts at the integration tip and lands fast-forward
  (no merge commit: `verify_gate` replays merge commits as default-branch merges and then sees no changes).
- Commit the failing test before the change that makes it pass.
- Tests at the spec's seams (its Testing Decisions), herdr, GitHub, mail, clock and models faked, state in temp dirs.
- The Jobbi release runs on this machine. Full suites go behind `heavy`. Never touch other sessions, the running
  tingfinn, the installed Pibbi, or anything in `~/.pi/agent/herr-nilsson/` except to read it.
- Open PRs and other sessions edit the same files: #403 (verify gate, core rules, implement-spec prompt), #407 (wizard,
  nilsson-inbox, herr-nilsson skill, implement-spec prompt), branch `feat/pull-requests-column` (tingfinn board).
  Look at their diff before editing such a file, and keep edits there small.
- Fix every claim the change makes wrong: skill, prompts, READMEs, comments, test titles, CHANGELOG.

## Decisions

- New state lives beside the decisions file, one file per concern, named like the existing ones; never in the
  decisions file unless herr-nilsson or David edits it.
- One lock guards the decisions file for every writer (#410).

## Settled by David, 22 December 2026 (in the issues)

- No question for David in herr-nilsson's own tab: #422 changes what #410 landed.
- Nothing starts without a Priority, its own or its source or parent spec's: #423; #414 is edited to match.
- #422-#425 joined this spec, before the tickets left. PR #407 is merged in, so #422 is free; #424 and
  #425 wait for #422.
- #426 (input field on the board) comes after #425. **Merge gate:** David sees it running and says yes on a card in the
  owner session's tab before PR #421 merges. Show it from a separate build with sample state, never the running tingfinn.
- #416 now also covers the standing orders; David approves the shortened list in a card before it replaces the live one.
  That is a step after the install, for the ready-for-human issue: no ticket edits the live file.

## Pace (David's main session, 22 December 2026, 13:49)

- As fast as possible, straight through, no stops between tickets. Every test and the review at ship stay.
- Scope is frozen at these 16 tickets: anything new is a separate issue outside #408. Settle questions inside the spec.
- Prepare the #426 card as soon as #426 has landed; keep building the other tickets while it waits.
- #412, #413, #415, #417 and #418 run beside #424-#426 as soon as their blockers allow (David, 22 December).
- Never hold work for the usage window: David has several accounts.

## State

- Landed: #409, #410, #411, #423, #422, #424, #417, #425, #412, #426, #414, #418, #413, #419, #416
- In progress: #415 (worktree `Pibbi.415-digest`, subagent running)

## Next

The pause of 22 December is cancelled: never hold work for the usage window (David has several accounts).
Finish what is left, no new scope, PR #421 green first.

1. #418, left: herr-nilsson skill (retro card mails, running the `plan add` line, `in owner/name` items), README.md (still says
   retro runs only by hand), tingfinn/README.md (kid `repo`, `retro.json`), dispatch.sh header comment, CHANGELOG, `check:diff`,
   reword the `wip:` commit. Its replay gave about 26 runs a week *before* the three-gate-rounds rule: replay again and tighten.
2. #426 has landed but its demo was not made: a script opening a separate build on sample state (temp dirs only), then David's
   card. PR #421 does not merge without his yes; mail `waiting:` to herr-nilsson when the card opens.
3. #413, then #415 (both the watcher), beside #414, #416, #419. The tests must use `tmpDir` from `test/sandbox.ts`.
4. PR #421's failing check is `no docs/wip on main`: it stays red until this folder is deleted, the last step before the merge.

- Merge order (updated 22 Dec): feat/auto-account-swap, #434, then #421 with main merged in. #403 is merged. David waits for the #425 guard in #421: be fast.
session also owns PR #401 now: keep it safe, no work on it yet. #433 is merged (its worktree `Pibbi.fix-tests-remove-temp-dirs`
can go).

#416: the shortened standing orders are drafted outside the repo, in `~/.local/state/spec408/` (`orders.short.md`, `dropped.md`, `orders.before.md`). David approves them in a card; herr-nilsson, the file's only writer, applies them after #421 is installed. The live file changes often: diff it against `orders.before.md` first.

David's yes (#426 demo, #416 orders): session `ask-408` in tab `ask #408` holds the card and mails spec408-owner `done:`. The demo is `~/.local/state/spec408/demo426/run.sh`, running in tab `board demo #426`; close that tab after his answer. PR #421 merges only after his yes to #426.

`spec437-owner` builds #437 (slots and ordering) on top of this branch and will mail about `capacity.sh` and `dispatch.sh`. Mail it every time this branch moves (each ticket merge, the merge of main, the merge of #421). #444 and #445 wait for #408.

David said yes to both (22 Dec): merge #426, use the short orders list; herr-nilsson has it live already. #421 does not wait for #434. After the merge: mail herr-nilsson and spec437-owner, and tell herr-nilsson that its ledger (130 KB, limit 8 KB) and one order line (621 bytes, limit 500) fail `pages.sh check`; `pages.sh put` fixes both.

Model rule (David, 22 Dec): every ticket implementation and every fix, the final review's included, goes to a subagent with model `claude-bridge/claude-sonnet-5-6`. The owner session (Opus 5.6) holds the spec, merges and checks; it writes no ticket code itself.

Right after #421 merges, not inside it: build https://github.com/daveHylde/Pibbi/issues/460 (implementers run on the profile's standard tier) as a small PR of its own on main, on Sonnet 5.6. Merged and installed: mail herr-nilsson `done:`. This file is deleted before the merge, so the issue holds the same order.

## Handoff, 22 December 15:10

Order of work now:

1. **#415** (branch `415-digest`, builder `610e30ea-8374-4ac`): rebased on #416, its last `check:diff` waits for a heavy slot (`/tmp/s408/415-check.log`). Then merge it here, check, push, mail spec437-owner that the board code and `herr-nilsson/*.md` are free.
2. **Ship #421**: `verify_gate` alone on this worktree; compare its files and lines with `git diff --stat origin/main...HEAD` (#3309). Fixes go to Sonnet 5.6, then the gate again. PR body draft: `~/.local/state/spec408/body.md`. Delete `docs/wip/spec-408-nilsson-in-control`, take in main, mark ready, green CI, ready gate. No wait for #434. Mail herr-nilsson and spec437-owner once merged.
3. **#461** (mail in the user's input field), BEFORE #460: worktree `Pibbi.461-inbox-never-in-editor`, builder prompt `~/.local/state/spec408/461.prompt.md`, model `claude-bridge/claude-sonnet-5-6`. Start it as soon as `CAPACITY_RESERVE_PCT=0 capacity.sh --ticket` says go, also before #421 has merged. Its PR opens on main after #421 merges (`git rebase --onto origin/main spec/408-nilsson-in-control`).
4. **#460** (implementers run on the standard tier), own PR on main, Sonnet 5.6.
5. Merged and installed: mail herr-nilsson `done:` for #461 and #460, each. Then clean up the worktrees.

- **#462** (narrower session, PR and progress columns; branch `462-board-columns`) is spec437-owner's own small PR on top of this branch, merged right after #421. It edits the column drawing in `tingfinn/internal/dash/priority.go`, its tests and the board part of `tingfinn/README.md`. They take the merge conflicts once #415 lands. Mail them when #415 lands here, when #421 merges, and before any other change to the board columns.

- **Priority from David, 22 December:** Pibbi and flow fixes first; Pibbi checks go first in the heavy line, Jobbi's waiting checks are asked to step behind. #421, then #461, #460. #463 (rolling updates) is spec463-owner's and has started. #468 and #469 wait for this branch.
