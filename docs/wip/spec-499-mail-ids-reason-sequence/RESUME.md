# Spec #499: questions and instructions keep their id, reason and sequence

- Spec: https://github.com/daveHylde/Pibbi/issues/499 (tickets: its sub-issues, plus #493)
- Integration branch `spec/499-mail-ids-reason-sequence`, worktree `/home/david/repos/Pibbi.spec-499-mail-ids-reason-sequence`
- Owner: herdr agent `spec499-owner`, reports to `herr-nilsson-pibbi` with `/home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh send herr-nilsson-pibbi 'from spec499-owner: …'` (`decide:`, `waiting:`, `stuck:`, `done:`, `progress:` only).
- Standing orders: `~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md`; read again before queueing a merge.

## Kickoff (verbatim)

/implement-spec 499 — started by the dispatcher for herr-nilsson-pibbi: first read the standing orders in /home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md if it exists (its rules bind you; read it again before you queue a merge), then run /home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh claim spec499-owner, your inbox; you report to herr-nilsson-pibbi with /home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh send herr-nilsson-pibbi from spec499-owner: …; decide: is for what herr-nilsson-pibbi can settle, a decision that is the user's you open yourself as a card (ask_user_question) in your own tab, mailing waiting: first; never notify the user. Past ~130k context Pibbi's inbox extension prompts you: hand off to a fresh session at your next natural stop (RESUME.md); a ticket subagent past it returns at its next natural stop with what is left, and a fresh one takes that over. Review once, with verify_gate: no review subagent per ticket or per fix

## Standing orders that shape the work

- Night run from 22 December 2026: David away, open no card; `decide:` with a recommendation to herr-nilsson-pibbi. Merging authorized.
- No `pi update`, Pibbi install, or restart of another session, until herr-nilsson lifts it.
- Ticket subagents on Sonnet 5.6 (`Implementer`).
- Every test run, a single file too, goes through heavy, one at a time across this session and its subagents, `--test-concurrency=4`: `flock /tmp/spec499-tests.lock heavy timeout 1800 <test command>`. Only typecheck and lint run bare. (Changed 22 December: David, "we should never be overloaded".)
- `bun run check:diff` takes no `--test-concurrency` and starts one test process per thread; hold it to 4 with `flock /tmp/spec499-tests.lock heavy timeout 1800 taskset -c 0-4 bun run check:diff`.
- verify_gate runs the full tests outside heavy: hold one heavy slot while it runs (`heavy sleep 1800 &`, keep the PID, wait until the sleep itself runs, end it after and check the slot is free). Skip a repeat round when the full check passed through heavy on that commit: CI plus one reviewer on the changes since the last review is enough.
- Before removing a ticket's worktree, end every check still running or waiting in it (by PID, its cwd is the worktree): one left behind held a heavy slot for 8 minutes.
- The spec branch needs its own full check through heavy before the ready gate; the tickets' checks do not count for it.
- Before the ready gate: compare what verify_gate's reviewers were given with `git diff --shortstat origin/main...HEAD` (#517). No changes or a smaller diff is not a review: start the reviewers by hand on the whole diff.
- `needs-human` was removed from the spec by herr-nilsson. The PR body must list what changes on cards and wizards, for David to read afterwards.

## Graph

#500 → #501, #502; #502 → #506; #500 + #502 → #493; #503 + #502 + #463 → #504 → #505; #508 → #509.
#463 reached main on 22 December and is merged in, so #504 can start.

## State

- Done: #500
- Done: #501
- Done: #502
- Done: #506. For the PR body: many always-on rules were reworded shorter to fit the new live-change rule (now just under 6000 B); the sequence rule itself sits in `/implement-spec` and herr-nilsson's skill, not in the always-on rules.
- Done: #493. Its choices, for the PR body: tingfinn counts a sent `decide:` only to `herr-nilsson*` or a shell variable; a `decided:` without an id also closes the only open question; `stuck:` alone still raises no `undecided`.
- Done: #503 (always-on rules budget raised from 5600 to 6000 B; name it in the PR body)
- Done: #508
- Done: #509
- Done: #504. For the PR body: a client that shows cards in its own dialogs (RPC) cannot be closed, the withdrawal is read afterwards.
- In progress: #505 (worktree `Pibbi.505-withdrawal-stops-wizard`, Implementer building)

## For the fix round after the review

- A withdrawal should be refused when its id was never issued, or when the sender neither asked nor passed on the question: a mistyped id now withdraws someone else's question (mail.sh `withdraw`, #502).

## Next

1. Merge each finished ticket (`git merge --no-ff`, trailer `Ticket: #<n>`), tick it in PR #521, end its leftover runs, `wt remove -D` its worktree, mail `progress:`.
2. #504 is merged, and main with #356 and #517 (4b6b5ef). The full check there failed only on test/withdraw-card.test.ts (its fake session lacks `getBranch`, new from main); 2aa7220 on the #505 branch fixes it. After #505: merge main again (#480, #483), then the full check.
3. Then: fix round notes above, full check through heavy, verify_gate with a held heavy slot, delete this file, rewrite the PR body (what changes on cards and wizards; rules budget 5600 → 6000 B; a herr-nilsson on old rules gets free text refused), CI, ready gate.
