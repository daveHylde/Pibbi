---
name: merge-train
description: "Land several PRs in one repo one at a time when main requires up-to-date branches and has no merge queue. Use when queueing, levelling or overseeing PRs to auto-merge."
---

The **train** is `merge-train.sh` beside this file: a script, no model, that lands the open PRs of a GitHub or Gitea
repo that have auto-merge on, one at a time. Each round (every 60 s) it brings the oldest BEHIND PR level with main, but only while no other
queued PR has CI running, so every PR merges on its own green run instead of racing the others back behind main.
It wakes you only when a PR needs a decision. A queued PR labelled `needs-human` (agents implemented it; a human verifies it before it merges) is pulled at once
and reported: queue it again once the human approves and the label is off.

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

Under `/herr-nilsson`, `ready-gate.sh [--yes | --approved <change> | --for <head> <owner>] <N>` (beside this file, run from the repo's checkout) does step 1 and
applies the run's merge mode, with no model: an implementation session runs it on its own PR, the train runs it (`--for`) on a green one nobody queued (A green PR nobody queued, below), and tingfinn's `e` runs
it with `--yes`, the user's override of the mode, of a hold and of a merge order. `--approved <change>` is the user's approval in a verify round, `<change>` the id its `verify` line gave: it answers the
mode's question but never passes a hold or a merge order, and the gate keeps it, so a later plain run needs no second yes, also after
a pull from the train. It covers only that change: after new work on the PR the gate puts `needs-human` back and says `verify`, whatever the mode. Merging the base branch in keeps it, unless that touched the
lines around the PR's own. It reads the mode from `merge_mode.mode` in the decisions file,
`<agent dir>/herr-nilsson/<owner_repo>.decisions.json` (no file or no mode counts as `none`; `<owner_repo>`, here and below, is what `forge repo key <owner/name>` prints: a Gitea repo's has its host before it). It prints one line whose
first word is the outcome, and exits with that outcome's code:

| Exit | Stdout | When | Then |
|---|---|---|---|
| 0 | `queued #N: …` | the PR is ready (below) and the mode allows it (`all`; `safe-only` with no risky path; any mode with `--yes` or an approval) | it ran `forge pr merge <N> --squash --auto`, matching the head whose CI it read, with a message of its own, without `[skip ci]` or its other spellings, which would skip CI on the base branch, and told the train, which reports the merge even when it lands before the next poll; with auto-merge off in the repo that merged the PR at once, and the line says so |
| 1 | `not-ready #N: CI: …; <k> unresolved review threads; …` | the PR is not ready (below): every reason is listed, but a branch rule's block only when it is the only one, `--yes` or an approval included | fix what it names, run the gate again |
| 3 | `decide #N: …` | mode `none` (or unset), or `safe-only` and the PR touches a risky path | it mailed `herr-nilsson-<repo>` `decide q<n>: merge #N? …`; wait for the yes |
| 4 | `verify #N: … on change <change>…` | `needs-human` on the PR, on an issue it closes (read in its own repo; one elsewhere is named `issue owner/repo#n`) or on its spec issue (branch `spec/<n>-…`, looked up in the PR's repo when no closed issue has that number), or the PR is no longer the change the user approved, whatever the mode, `--yes` included | run your verify round, keeping `<change>` for `--approved`; nothing is queued |
| 5 | `held #N: hold: <path globs> <reason>…` | the PR touches a path that a `- hold:` line in herr-nilsson's standing orders (`<owner_repo>.orders.md` beside the decisions file) names, whatever the mode or an approval, `--yes` excepted | nothing is queued, an approval is kept: it waits until the hold is lifted, then run the gate again |
| 6 | `waiting #N: after #A (shares <files>)…`, or `(live: <system>)` | `order.sh` (beside this file) says a merge order puts it after a PR that can still land, whatever the mode or an approval, `--yes` excepted | nothing is queued, an approval is kept: end your turn; once its turn has come the train runs the gate itself, or mails `your turn #N` when it leaves this PR alone (a draft, `merge-later`): then run the gate again |
| 7 | `unread #N: …`, ending with the command that reads the mail | it had to ask `decide:` while a mailbox of its pane held unread mail (herr-nilsson's `mail.sh`, Unread mail); with `--for`, while the owner's inbox did, and it names no command | nothing is queued or asked, and the mail stays unread: run that command alone, read the mail, then run the gate again |
| 2 | (stderr) | bad arguments, or `forge`, the queue or the mail failed, or the standing orders cannot be read | |

A PR is ready when `ci-green.sh` exits 0 (else each failing, running or missing run is named), no review thread is
open, it does not conflict with its base branch (merge the base in, resolve, wait for green CI) and it is not a draft
(`forge pr ready <N>`; the gate does not mark it ready itself). With auto-merge off in the repo (`allow_auto_merge` false;
unseen by the token counts as on) it must also be able to merge at once, `mergeStateStatus` `CLEAN`, `HAS_HOOKS` or
`UNSTABLE`: a PR behind its base or blocked by a branch rule cannot wait in the train there, so merge the base in or
get what the rule wants; for any other state run the gate again. With auto-merge on, those PRs queue for the train. A
mergeability the forge has not worked out yet (`UNKNOWN`) is read up to 3 more times, 2 s apart.

Readiness is checked first, so `verify`, `held`, `waiting` and `decide` come only for a ready PR, in that order; `unread` comes in place of `decide`. `safe-only`'s risky paths are built in,
with no per-repo override: migrations (`*migrat*`), CI config (`.github/`, `.gitlab-ci.yml`, `.circleci/`,
`.buildkite/`, Azure Pipelines, Jenkinsfile), infra and deploy (`infra/`, `*deploy*`, Terraform, Bicep, `k8s/`,
`helm/`, `charts/`, Dockerfiles, compose files), dependency manifests and lockfiles (npm, Bun, Yarn, pnpm, Go, Cargo,
Python, Ruby, .NET, Maven, Gradle, Composer, Nix) and auth and secrets (`*auth*`, `*secret*`, `*credential*`,
`*password*`, `.env` files, `.pem`, `.key`). The globs are in the script's `risky`. A deleted public API is not
detected.

A **merge order** is a standing-orders line, `- order: #A #B #C <reason>`, or `- order: #A #B live: <system> <reason>`
for PRs that change the same live system. `order.sh <N>` prints what `#N` waits for: each earlier PR of such a line that
can land soon (open, not a draft, not `needs-human`, not conflicting, no failed check, no unresolved thread, and no `- hold:` line covering its files unless its auto-merge is on) and shares
a file with `#N` (a renamed file's old path counts), or whose line says `live:`. Any other earlier PR is passed. The
gate notes a wait as `waiting-<N>` in the train's state dir. A later run drops the note when it queues the PR or, without
`--yes`, ends in another outcome; a failed run and a `--yes` run that does not queue keep it.

### A green PR nobody queued

The train runs the gate itself, without `--yes`, on an open PR of this repo that is not a draft once the same head has been
green (`ci-green.sh`) for 2 minutes, so a PR does not wait for a session that is busy, idle or stopped. A new head starts
the 2 minutes over. Every refusal of the gate holds.

- **Not finished, though the PR is green** (a live step to do first, a review still running): keep it a draft, or label it
  `merge-later` (`forge label create merge-later` once per repo, then `forge pr edit <N> --add-label merge-later`). The
  train leaves it alone until the label is off; a session that runs the gate itself is not stopped by it.
- **Once per head.** The train skips a head the gate has judged, whoever ran it, and one that was pulled or taken off the
  train; it notes them as `gated-<N>` in its state dir. Fixed without a new commit (a resolved thread, a label taken off): run the gate yourself.
  It tries again by itself after a failed call or unread mail, after `held` once the standing orders change, and after
  `waiting` once the turn has come.
- **Who hears of it.** `queued` and `waiting`: nobody, the train's usual reports follow. `not-ready`, `verify` and `held`: the owner.
  `decide`: asked in the owner's name, so the answer goes to it. An owner that is no live agent in herdr, or stopped on a usage limit: herr-nilsson
  stands in for it. The limit is seen only where herdr knows the session's file, as for Pi. After 5 rounds of failed calls the owner is told once, after 5 of unread mail herr-nilsson.
- **A PR no session owns** is not queued: herr-nilsson is told of it once.

## 2. Start the train

One train per repo; a second start exits with "a train already runs". From the repo's checkout, in the background:

```bash
nohup <skill dir>/merge-train.sh --notify <your herdr name or pane ID> > /tmp/merge-train-<repo>.log 2>&1 &
echo $! > /tmp/merge-train-<repo>.pid
```

It keeps running while the queue is empty, for 12 hours (`--hours`). Check it with `kill -0 $(cat <pid file>)` and
`tail` on the log; restart it the same way if it has stopped. Each report goes to the PR's owner on the board
(see the script's header), and to `--notify` only when the PR has none; without `--notify` an unowned PR's report goes
to `herr-nilsson-<repo>`. Without herdr, read the log.
Under `/herr-nilsson`, the work board (tingfinn `--train`) runs the train as its child instead, reporting to
herr-nilsson for PRs no session owns, and stops it when it quits. `SIGUSR1` ends the train after its round, a
merge in progress finished.

### status.json

The train writes `status.json` in its state dir, `${XDG_STATE_HOME:-~/.local/state}/merge-train/<owner_repo>/`
(atomically, via a temp file), at start, after each round and on exit. The work board (tingfinn) shows it;
`jq . <state dir>/status.json` reads it too. A file saying `running` whose `pid` is gone means the train died.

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
    { "pr": 42, "title": "Add feature", "merge_state": "BLOCKED", "ci": "running", "notify": "herr-nilsson-r" }
  ],
  "next": 42,
  "last_merged": { "pr": 40, "at": "2026-12-18T09:30:00Z" },
  "last_pulled": { "pr": 41, "at": "2026-12-18T09:00:00Z", "reason": "it conflicts with main" }
}
```

- `queue`: open PRs with auto-merge on, in landing order: not BEHIND first, then BEHIND, each by number.
- `merge_state`: the PR's `mergeStateStatus`, in GitHub's words on both forges.
- `ci`: `running`, `passing`, `failing`, or `""` when not checked (BEHIND).
- `notify`: the train's `--notify`; absent without one.
- `next`: the first car; `0` when the queue is empty.
- `last_merged`, `last_pulled`: `null` until one happens; kept across restarts.

## 3. Act on its reports

Reports arrive as messages `from merge-train (<repo>): …`, to the PR's owning session (the sessions file's `owners`,
one naming herr-nilsson only after the sessions next, then its kid listing the PR or its branch, then the decisions file's `adopted`, then the first
`spec<n>-owner` that has claimed its inbox, `<n>` being the number in the PR's branch (`<n>-…`), that issue's parent, an issue the PR closes or that one's
parent (this repo's issues only); the forge is asked for the last three only when the branch's own number names no such session), else to `--notify`, else to `herr-nilsson-<repo>`: into the receiver's inbox (a session's `inbox`, else its `name`) when it has claimed one with herr-nilsson's `mail.sh claim`, else typed into its agent's pane (by its `name`) with `herdr agent prompt`. One refused while the receiver waits on its user is resent next round. One whose receiver's session is gone (mail.sh exit 6) goes to `herr-nilsson-<repo>` instead, saying whom it was for; while his own mail waits for him.

- **your turn #N** (a PR the gate left `waiting`; at the end of each round the train runs `order.sh` for every note,
  stopping at its first blocker, and drops the note of a merged or closed PR): nothing is left to wait for, so its owner
  runs the gate again. Told once, and only when the train does not run the gate on it itself (A green PR nobody queued). A check that fails is logged in the train's log, once per error; a note not checked
  for 15 minutes is no longer a wait to tingfinn.
- **#N is green but not queued: <outcome>**: the train ran the gate for you. Do what the outcome's row above says.
- **#N could not be read for 5 rounds**: a queued PR the forge does not answer for holds up those behind it. The train keeps trying; look at the error it quotes.
- **merged #N**: the work is done. Close the author's session and `wt remove` its worktree (`-D` after a squash merge).
  A spec session's PR for one of its tickets ends only that ticket: remove its worktree; the session goes on.
- **pulled #N** (auto-merge is now off, the train has moved on to the next PR): hand the PR back to its author with the
  reason, who owns the branch again until they report it ready and you queue it again (step 1). The reasons:
  - a check failed twice on one head commit level with main (the train already reran the failed jobs once, so a
    flake does not get here): the author fixes it;
  - it conflicts with main (on Gitea, seen in two rounds in a row, as it says the same while still checking): the author merges main and resolves;
  - blocked with no check failing or running for 3 rounds: a required review or an unresolved thread. Look before
    handing back; a missing approval may be yours or the user's to give.
