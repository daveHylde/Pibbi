---
name: merge-train
description: "Land several PRs in one repo one at a time when main requires up-to-date branches and has no merge queue. Use when queueing, levelling or overseeing PRs to auto-merge."
---

The **train** is `merge-train.sh` beside this file: a script, no model, that lands the open PRs of a GitHub or Gitea
repo that have auto-merge on, one at a time. Each round (every 60 s) it brings the oldest BEHIND PR level with main, but only while no other
queued PR has CI running, so every PR merges on its own green run instead of racing the others back behind main.
A queued PR labelled `needs-human` (a human verifies it before it merges), `on-hold` or `merge-later` is pulled at once:
queue it again once the label is off. So is a queued draft: queue it again once it is ready.

## 1. Queue a PR

Queue only a PR whose author has handed it over and stopped pushing: CI green, review findings fixed, no open threads.
CI green means `ci-green.sh <N>` (beside this file) exits 0: the PR's head commit has a successful run and the latest run of every
workflow completed with `success`, `skipped` or `neutral` (a review workflow run on `workflow_run` attaches to main's
commit, leaving the head only a skipped `review_requested` run). Mergeable state is not proof: an `UNSTABLE` PR whose runs were cancelled would
merge before its CI ran. A cancelled run is re-run by the script (and blocks, so ask again once it finishes); a failed,
running or missing one only blocks. Run it again before declaring a PR merged-ready.
`ci-green.sh` prints the head it judged: queue only that one, with a squash message of its own (GitHub's default quotes the commits, and a `[skip ci]` in one skips CI on the base branch):

```bash
head=$(<this dir>/ci-green.sh <N>) && [ -n "$head" ] && message=$(forge pr squash-message <N>) && [ -n "$message" ] &&
forge pr merge <N> --squash --auto --match-head-commit "$head" --subject "${message%%$'\n'*}" --body-file - <<<"${message#*$'\n\n'}"
```

A message that cannot be read or is empty: stop and report it, never merge with the default. (Not squash: the repo's merge method, without the message.) The branch is now the train's;
nobody else pushes to it or runs `forge pr update-branch` on it.

### The ready gate

`ready-gate.sh [--approved <change>] <N>` (beside this file, run from the repo's checkout) does step 1 with no model.
It prints one line whose first word is the outcome, and exits with that outcome's code:

| Exit | Stdout | When | Then |
|---|---|---|---|
| 0 | `queued #N` | ready: CI green, no unresolved thread, no conflict, not a draft, and no hold label | with auto-merge off, it merged at once; with auto-merge on, the train lands it |
| 1 | `not-ready #N: …` | it lists what is missing, including `on-hold` or `merge-later` | fix it or remove the label, run the gate again |
| 4 | `verify #N: … on change <change>` | the PR, an issue it closes or its spec issue (`spec/<n>-…`) has `needs-human` | run your verify round; nothing was queued |
| 2 | (stderr) | bad arguments, or the forge or the queue failed | read the error |

`--approved <change>` is the user's approval in a verify round, `<change>` the id its `verify` line gave. The gate keeps
it, so a later plain run needs no second yes, also after a pull from the train. It covers only that change: after new
work on the PR the gate puts `needs-human` back and says `verify`. Merging the base branch in keeps it, unless that
touched the lines around the PR's own.

## 2. Start the train

One train per repo; a second start exits with "a train already runs". From the repo's checkout, in the background:

```bash
nohup <skill dir>/merge-train.sh > /tmp/merge-train-<repo>.log 2>&1 &
echo $! > /tmp/merge-train-<repo>.pid
```

It keeps running while the queue is empty, for 12 hours (`--hours`). Check it with `kill -0 $(cat <pid file>)` and
`tail` on the log; restart it the same way if it has stopped. It tells nobody: what it merged and pulled is in the log
and in status.json.

### status.json

The train writes `status.json` in its state dir, `${XDG_STATE_HOME:-~/.local/state}/merge-train/<owner_repo>/`
(atomically, via a temp file), at start, after each round and on exit.
`jq . <state dir>/status.json` reads it. `<owner_repo>` is what `forge repo key <owner/name>` prints. A file saying `running` whose `pid` is gone means the train died.

```json
{
  "version": 1,
  "repo": "owner/name",
  "updated_at": "2026-12-18T10:00:00Z",
  "running": true,
  "pid": 12345,
  "started_at": "2026-12-18T08:00:00Z",
  "stops_at": "2026-12-18T20:00:00Z",
  "queue": [
    { "pr": 42, "title": "Add feature", "merge_state": "BLOCKED", "ci": "running" }
  ],
  "next": 42,
  "last_merged": { "pr": 40, "at": "2026-12-18T09:30:00Z" },
  "last_pulled": { "pr": 41, "at": "2026-12-18T09:00:00Z", "reason": "it conflicts with main" }
}
```

- `queue`: open PRs with auto-merge on, in landing order: not BEHIND first, then BEHIND, each by number.
- `merge_state`: the PR's `mergeStateStatus`, in GitHub's words on both forges.
- `ci`: `running`, `passing`, `failing`, or `""` when not checked (BEHIND).
- `next`: the first car; `0` when the queue is empty.
- `last_merged`, `last_pulled`: `null` until one happens; kept across restarts.

## 3. Act on its log

- **merged #N**: the work is done. The author's shipping session follows `shippediduda`'s [`CLEANUP.md`](../shippediduda/CLEANUP.md): check its issues, remove the author's worktree and local/remote branches (`wt remove`, `-D` after a squash merge), remove the session's machine label with CLEANUP's other-session guard, and report briefly. The tab stays open.
- **#N could not be read for 5 rounds**: a queued PR the forge does not answer for holds up those behind it. The train
  keeps trying; look at the error it quotes.
- **pulled #N** (auto-merge is now off, the train has moved on to the next PR): its author owns the branch again, fixes
  the reason and queues it again (step 1). The reasons:
  - a check failed twice on one head commit level with main (the train already reran the failed jobs once, so a
    flake does not get here);
  - it conflicts with main (on Gitea, seen in two rounds in a row, as it says the same while still checking): merge
    main and resolve;
  - blocked with no check failing or running for 3 rounds: a required review or an unresolved thread. Look before
    handing back; a missing approval may be yours or the user's to give;
  - labelled `needs-human`, `on-hold` or `merge-later`: say which label holds it; it merges only after the label is off.
