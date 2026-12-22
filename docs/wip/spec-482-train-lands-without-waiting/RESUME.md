# Spec 482: finished PRs land without waiting

- Spec: https://github.com/daveHylde/Pibbi/issues/482 (tickets #387, #450, #447, built in that order, one at a time)
- Worktree: /home/david/repos/Pibbi.spec-482-train-lands-without-waiting, branch `spec/482-train-lands-without-waiting`
- Kickoff: "Use the `implement-spec` skill … 482 — started by the dispatcher for herr-nilsson-pibbi"; standing orders in `/home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md`; inbox `spec482-owner`; report to `herr-nilsson-pibbi` with `skills/pibbi/herr-nilsson/mail.sh send herr-nilsson-pibbi 'from spec482-owner: …'` (decide:, waiting:, stuck:, done: only). Review once, with `verify_gate`, after the last ticket.

## State

- Done: #387
- In progress: #450 (landed; last fix: an earlier PR a `- hold:` covers is passed, on branch 450-held-pr-passed)
- Done: #447

## Design decisions

### #387
As the ticket says: owner and repo from each closing reference; the branch number only when no closing reference carries it.

### #450
- A merge order is a standing-orders line, `- order: #A #B #C <reason>`. herr-nilsson never mails "you are next"; every session runs the gate as soon as its PR is green.
- `skills/pibbi/merge-train/order.sh <pr>` prints what the PR must wait for: each earlier PR of an order line that is still open, can land soon, and shares a file with it. No shared file: no wait. `- order: #A #B live: <system>` waits without a shared file.
- "Can land soon": not a draft, not `needs-human`, not conflicting, no failed check, no open review thread. Otherwise it is passed (David: "one not ready at its turn is passed").
- The gate calls it after the holds. Waiting is a new outcome, `waiting #N: after #A (shares <files>)`, exit 6; nothing is queued. `--yes` passes it, `--approved` does not. The gate notes the wait in the train's state dir.
- Each round the train runs `order.sh` again for every noted wait; once nothing is left to wait for, it reports to the PR's owner that it can run the gate again, and drops the note.
- The board and the watch treat a noted wait as a legitimate wait only while the note exists.

### #447
- `train.Supervise` never gives up: after the 12 hours it starts a new run at once; after repeated refusals or a failed start it keeps trying at a slower pace (5 minutes), saying so once.
- After a reboot: a script `skills/pibbi/herr-nilsson/board-up.sh` starts tingfinn beside herr-nilsson when it is not running (what `start.md` step 5 does by hand). An extension runs it when herr-nilsson's session starts, and `start.md` uses the same script.
- The board says since when and why a train is down (its hours, refused to start, cannot start, died or the machine restarted), and when it is tried again.
- A red Actions run on main is worded as a run on main, apart from the train's state.

Next: land that fix, merge origin/main, `verify_gate` on this worktree, fix findings in one Implementer, gate again, delete docs/wip, PR #491 ready, CI, ready gate.
