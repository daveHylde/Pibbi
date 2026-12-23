# Spec #480: herr-nilssons know their peers

Kickoff line, verbatim: `/implement-spec 480 — started by the dispatcher for herr-nilsson-pibbi: first read the standing orders in /home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md if it exists (its rules bind you; read it again before you queue a merge), then run /home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh claim spec480-owner, your inbox; you report to herr-nilsson-pibbi with /home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh send herr-nilsson-pibbi from spec480-owner: …; decide: is for what herr-nilsson-pibbi can settle, a decision that is the user's you open yourself as a card (ask_user_question) in your own tab, mailing waiting: first; never notify the user. Past ~130k context Pibbi's inbox extension prompts you: hand off to a fresh session at your next natural stop (RESUME.md); a ticket subagent past it returns at its next natural stop with what is left, and a fresh one takes that over. Review once, with verify_gate: no review subagent per ticket or per fix`

Spec: https://github.com/daveHylde/Pibbi/issues/480, tickets #456 and #459. PR: https://github.com/daveHylde/Pibbi/pull/539 (draft).
Worktree: `~/repos/Pibbi.spec-480-nilsson-peers`, branch `spec/480-nilsson-peers`; the only worktree of this spec left.
Design: `git show 32690da:docs/wip/spec-480-nilsson-peers/RESUME.md`.

## State

- Done: #456, #459 and #480 (parts A and C), all on the branch.
- Done: verify_gate round 1 (9 findings: 7 standards, 2 spec); fixes are commits 82e8ef0..16aae60.
- The full `check:diff` passed before the review; since the fixes only the touched test files, typecheck and changelog-verified ran, so diff coverage of the fixes is unchecked.
- PR #539 conflicts with main since #528 landed (23 Dec 01:31).

## Next

From herr-nilsson, 23 Dec: go on without stopping: merge main in, full check through `heavy`, verify_gate, CI, ready gate. Start a reviewer by hand (strong tier, Opus) on whatever the gate passes unread, conflict resolutions included.

1. Merge `origin/main` and resolve the conflicts, then the full check through `heavy`. Delete this file in the finishing commit, push.
2. verify_gate again on the worktree, which reruns the checks and reviews the fixes. The standing orders say to hold a heavy slot meanwhile (`setsid nohup heavy sleep 1800 &`, wait until its `sleep` child runs, end it after).
   Dismissed finding, for the gate: the wizard pane takes the focus when the session's own pane has it. Decided without David, reason on #459; he can change it.
3. Rewrite the PR body (keep `Closes #480`, `#456`, `#459`), post the gate's report on the PR, `gh pr ready 539`, ci-watch in the background.
4. Read the standing orders again, then the ready gate from the worktree, and own the PR to the merge and cleanup.

## Know

- PR #521 (#499) rewrites `mail.sh`, `mail.md` and `SKILL.md`. If it lands first: keep `if forward "$to" "$text"; then :; elif …` at its delivery point, inside its exit trap; its refusals and ids come before it; its merge-train and mail tests may need the herdr stub handling used here (`PIBBI_MAIL_FORWARDED=1`). Its rule on what herr-nilsson may send must let peer mail and `hello:` through (mail to a herr-nilsson is exempt there).
- `skills/pibbi/herr-nilsson/SKILL.md` is at 15,859 of 16,384 bytes (test limit).
- `taskset -c 0-3` caps `bun run check:diff`; a trailing `--test-concurrency=4` does not reach node.

## Decisions taken without David (put in the done: mail)

- An unreachable machine is warned about and does not stop a herr-nilsson from starting.
- Any open wizard on a machine holds its rollout, read from session state by code.
- The wizard pane's focus exception above.

Known limits: two herr-nilssons starting in the same second can both pass `take`; a focus command inside a script file is not caught.

## Skills

- `/home/david/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/spec-branch/SKILL.md` (§ 4, CI wait)
- `/home/david/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/merge-train/SKILL.md` (§ The ready gate)
