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
- A usage limit stops the work → continue when it resets.

## State

- Landed: #409, #410, #411, #423, #422, #424, #417, #425, #412, #426
- Paused: #418 (worktree and local branch `Pibbi.418-automatic-retro`, committed as `wip:`, not pushed; agent 5851cd9a-1833-469)
- Not started: #413, #414, #415, #416, #419 (in that order)

## Next

Paused by herr-nilsson on 22 December, about 14:20, for the usage window. A user timer (`spec408-resume`) prompts this session at 17:32.
Finish what is left, no new scope, PR #421 green first. Merge #433 (temp directories) first if it is still open; it is already
merged into this branch, so merge main in again after it lands.

1. #418, left: herr-nilsson skill (retro card mails, running the `plan add` line, `in owner/name` items), README.md (still says
   retro runs only by hand), tingfinn/README.md (kid `repo`, `retro.json`), dispatch.sh header comment, CHANGELOG, `check:diff`,
   reword the `wip:` commit. Its replay gave about 26 runs a week *before* the three-gate-rounds rule: replay again and tighten.
2. #426 has landed but its demo was not made: a script opening a separate build on sample state (temp dirs only), then David's
   card. PR #421 does not merge without his yes; mail `waiting:` to herr-nilsson when the card opens.
3. #413, then #415 (both the watcher), beside #414, #416, #419. The tests must use `tmpDir` from `test/sandbox.ts`.
4. PR #421's failing check is `no docs/wip on main`: it stays red until this folder is deleted, the last step before the merge.

From herr-nilsson during the pause: merge order is #403, #434, then #421 with main merged in (all touch CHANGELOG.md). This
session also owns PR #401 now: keep it safe, no work on it yet. #433 is merged (its worktree `Pibbi.fix-tests-remove-temp-dirs`
can go).
