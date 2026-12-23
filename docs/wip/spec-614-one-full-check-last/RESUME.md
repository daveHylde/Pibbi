# RESUME: spec #614, one full check last

Spec: https://github.com/daveHylde/Pibbi/issues/614
Worktree: `/home/david/repos/Pibbi.spec-614-one-full-check-last`, branch `spec/614-one-full-check-last`.

## State

- Done: #615 (squashed here, local: not pushed, its box in PR #631 not ticked)
- In progress: #616 (worktree `/home/david/repos/Pibbi.616-strict-group`; also: a targeted check that rewrites files must not end in go ahead)
- In progress: #617 (worktree `/home/david/repos/Pibbi.617-open-pr-targeted-only`)
- In progress: #618 (worktree `/home/david/repos/Pibbi.618-pibbi-targeted-check`)
- Not started: #619 (blocked by #616, #617)

## Decisions

- q731073 (herr-nilsson): #615 builds on #523's branch, merged in here. No ready gate for PR #631 before #523 is on `main` and `main` is merged in.
- #549 compared: it changes how the check command is run (`heavy`), not when. No work redone; whoever lands second merges.
- i731129 (herr-nilsson): no local full check outside `verify_gate`; a ticket runs its targeted test files only.
- #616 and #617 both hook into `planCheck` in `extensions/verify-gate/index.ts`.
- q731149 (herr-nilsson): the machine's login sockets are gone and a reboot is likely. No `gh`, push or login until he mails that it is repaired; local work goes on. Then: push, tick the merged tickets in PR #631.
- Copies of the spec, tickets and implementer rules: `~/.local/state/spec614/` (outside `/tmp`, survives a reboot; delete at the end). After a reboot the implementers are gone: start new ones from their branches' last commits.

## Next

Paused 2026-12-23 13:57 for a reboot (i731196). Start nothing until herr-nilsson mails after it. The Claude 5-hour limit was also hit; it resets at 16:00.

No subagent runs any more. Each branch holds its last work, all local:

- #616: the rewrite gap from #615 is fixed (c38b962); strict paths are in the gate (97420dc); no test result was reported, so run them first. Left: reviewers' STRICT line, `task_done`, docs. `616-edit.py` beside the spec copies is the implementer's unfinished edit script (not reviewed).
- #617: tests in a `wip:` commit (5dde56c); no test result was reported. Left: the PR lookup, the shortcut in `planCheck`, docs.
- #618: tests committed red (04f7d70). Left: the command, settings, load smoke in the full check, CI type check, AGENTS.md.

Then: one new `Implementer` per ticket from its branch, with `~/.local/state/spec614/rules.md`; merge #616, #617, #618; #619; `verify_gate`; CI; ready gate (after #523 is on `main` and `main` is merged in).

Not pushed: everything after f20a933 on the spec branch, and all ticket branches. PR #631 has no box ticked yet (#615 is done).
