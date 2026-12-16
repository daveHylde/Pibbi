---
name: merge-train
description: "Land several PRs in one repo one at a time when main requires up-to-date branches and has no merge queue. Use when queueing, levelling or overseeing PRs to auto-merge."
---

The **train** is `merge-train.sh` beside this file: a script, no model, that lands a repo's open PRs with auto-merge
on, one at a time. Each round (every 60 s) it brings the oldest BEHIND PR level with main, but only while no other
queued PR has CI running, so every PR merges on its own green run instead of racing the others back behind main.
It wakes you only when a PR needs a decision.

## 1. Queue a PR

Queue only a PR whose author has handed it over and stopped pushing: CI green, review findings fixed, no open threads.
Then `gh pr merge <N> --squash --auto` (the repo's merge method if it is not squash). The branch is now the train's;
nobody else pushes to it or runs `gh pr update-branch` on it.

## 2. Start the train

One train per repo; a second start exits with "a train already runs". From the repo's checkout, in the background:

```bash
nohup <skill dir>/merge-train.sh --notify <your herdr name or pane ID> > /tmp/merge-train-<repo>.log 2>&1 &
echo $! > /tmp/merge-train-<repo>.pid
```

It keeps running while the queue is empty, for 12 hours (`--hours`). Check it with `kill -0 $(cat <pid file>)` and
`tail` on the log; restart it the same way if it has stopped. Without herdr, drop `--notify` and read the log.

## 3. Act on its reports

Reports arrive as prompts `from merge-train (<repo>): …`; one refused while you wait on your user is resent next round.

- **merged #N**: the work is done. Close the author's session and `wt remove` its worktree (`-D` after a squash merge).
- **pulled #N** (auto-merge is now off, the train has moved on to the next PR): hand the PR back to its author with the
  reason, who owns the branch again until they report it ready and you queue it again (step 1). The reasons:
  - a check failed twice on one head commit level with main (the train already reran the failed jobs once, so a
    flake does not get here): the author fixes it;
  - it conflicts with main: the author merges main and resolves;
  - blocked with no check failing or running for 3 rounds: a required review or an unresolved thread. Look before
    handing back; a missing approval may be yours or the user's to give.
