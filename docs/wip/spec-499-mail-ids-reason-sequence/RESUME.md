# Spec #499: questions and instructions keep their id, reason and sequence

- Spec: https://github.com/daveHylde/Pibbi/issues/499 (tickets: its sub-issues, plus #493)
- Integration branch `spec/499-mail-ids-reason-sequence`, worktree `/home/david/repos/Pibbi.spec-499-mail-ids-reason-sequence`
- Owner: herdr agent `spec499-owner`, reports to `herr-nilsson-pibbi` with `/home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh send herr-nilsson-pibbi 'from spec499-owner: …'` (`decide:`, `waiting:`, `stuck:`, `done:`, `progress:` only).
- Standing orders: `~/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md`; read again before queueing a merge.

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
#504 and #505 wait for spec #463 (PR #471) to reach main; then merge `origin/main` in first.

## State

- Done: #500
- In progress: #501 (branch `501-unread-mail-first`)
- Done: #502
- In progress: #506 (branch `506-sequence-follows-code`)
- In progress: #493 (branch `493-open-questions-by-id`)
- Done: #503 (always-on rules budget raised from 5600 to 6000 B; name it in the PR body)
- Done: #508
- Done: #509

## For the fix round after the review

- A withdrawal should be refused when its id was never issued, or when the sender neither asked nor passed on the question: a mistyped id now withdraws someone else's question (mail.sh `withdraw`, #502).

## Next

Merge each finished ticket, start the new frontier.
