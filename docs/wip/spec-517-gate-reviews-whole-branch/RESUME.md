# Resume: #517, a pass never covers lines no reviewer read

Kickoff line, verbatim:

> Use the `implement-spec` skill: read its `SKILL.md` and follow it. Context: 517 — started by the dispatcher for herr-nilsson-pibbi: first read the standing orders in /home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md if it exists (its rules bind you; read it again before you queue a merge), then run /home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh claim spec517-owner, your inbox; you report to herr-nilsson-pibbi with /home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh send herr-nilsson-pibbi from spec517-owner: …; decide: is for what herr-nilsson-pibbi can settle, a decision that is the user's you open yourself as a card (ask_user_question) in your own tab, mailing waiting: first; never notify the user. Past ~130k context Pibbi's inbox extension prompts you: hand off to a fresh session at your next natural stop (RESUME.md); a ticket subagent past it returns at its next natural stop with what is left, and a fresh one takes that over. Review once, with verify_gate: no review subagent per ticket or per fix

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/517, all comments (the scope grew twice)
- PR: https://github.com/daveHylde/Pibbi/pull/538 (draft, closes #517)
- Integration worktree: `/home/david/repos/Pibbi.spec-517-gate-reviews-whole-branch`; ticket worktree: `/home/david/repos/Pibbi.517-gate-review-base` (branch `517-gate-review-base`, at 0c90503: fast-forward it to the spec branch before use)
- Skills: `implement-spec` (with its Pibbi additions), `tdd` for the implementer, `merge-train` § The ready gate, `spec-branch` § 4 (CI wait)

## State

- In progress: #517 (all four forms and gate round 1's six findings merged; three findings on that fix round open)

Gate round 1 ran on c50a32e with both reviewers on the whole branch. One CombinedReviewer then read the fixes, `git diff b035fdc 0c90503`. `check:diff` passed through heavy on 0c90503; `main` (#471) was merged in after that and only typecheck has run since.

## Open findings, all reproduced by the reviewer, none fixed

1. `extensions/verify-gate/lib.ts:275`: `hasVerdict` takes any word after "findings:" as a verdict, so a reviewer cut off mid-review ("Next I will write up the findings: first I need…") or an echoed `FINDINGS: <count>` counts as a review, and the next unchanged `verify_gate` passes. Only `NONE` or a number is a verdict.
2. `extensions/verify-gate/index.ts:706`: after a `/verify` round without a verdict the agent is told to call `task_done`, which passes on the check alone and clears the base (`endTask`); the next `/verify` on unchanged work launches nobody. Keep the base, and do not send the agent to `task_done`.
3. `extensions/verify-gate/index.ts:669`: a reviewer that always ends without a verdict gives `verify_gate` a loop with no exit (seven unchanged calls, seven "problems found" rounds).

Suggested for 2 and 3, not decided: when a missing verdict is the only problem, end the round as not verified ("stop and report this to the user"), as a timeout does; it keeps the base already. A round with real findings beside a missing verdict still goes back to be fixed, and needs an exit too.

## Next

1. One fresh `Implementer` (standing orders: `model: claude-bridge/claude-sonnet-5-6`, tests through `heavy`) fixes the three, failing tests first, and runs `check:diff` through heavy on its last commit.
2. Merge it here. One reviewer on that fix only; standing orders let it replace a repeat gate round when `check:diff` passed through heavy on that commit.
3. Update PR #538's body: its Merge Danger names the uncapped relaunch, which finding 3 removes.
4. Delete this file, push, `gh pr ready 538`, wait with `ci-watch.sh`, reread the standing orders, run the ready gate.

## Notes

- The installed gate is still the old one: do not trust "reviewed earlier" from it. Before `verify_gate`, hold a heavy slot (standing orders).
- `bun install` leaves an untracked `bun.lock`: delete it.
- The gate output behind the PR 471 sighting was not found; the `task_done` "reviewed earlier" line (fixed) is a guess at it.
- No subagents running, no heavy slot held, no open user decisions.
- Retro candidates, not noted yet: reviewers found the crash hole only at the gate; `verify_gate` runs its tests outside `heavy`.
