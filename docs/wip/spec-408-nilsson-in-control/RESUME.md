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

- One ticket at a time, in the order below; each branch `<n>-<slug>` starts at the integration tip and lands fast-forward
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
- #422-#425 joined this spec, before the tickets left. #422 waits for PR #407 to reach main; #424 and #425 wait for #422.
  While #407 is open, take the next unblocked ticket rather than wait.
- #426 (input field on the board) comes after #425. **Merge gate:** David sees it running and says yes on a card in the
  owner session's tab before PR #421 merges. Show it from a separate build with sample state, never the running tingfinn.
- #416 now also covers the standing orders; David approves the shortened list in a card before it replaces the live one.
  That is a step after the install, for the ready-for-human issue: no ticket edits the live file.

## State

- Landed: #409, #410
- In progress: #411 (worktree `Pibbi.411-watch-every-session`, subagent running)
- Not started: #423, #422, #424, #425, #426, #412, #413, #414, #415, #416, #417, #418, #419 (in that order)

## Next

Land the ticket in progress, then start the next.
