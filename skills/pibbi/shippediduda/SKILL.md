---
name: shippediduda
description: "Ship it: ready PR, green checks, feedback handled, squash-merge — or a named blocker. Modes: green|auto|draft|cleanup."
argument-hint: "[green|auto|draft|cleanup] [#PR] [extra guidance]"
disable-model-invocation: true
---

Ship this task's work as a PR against the default branch, from the worktree it was made in, following the user's extra guidance.

Zero-config: labels are the repo's business, a review bot is either a required check or one the repo's docs describe, and the repo's identity comes from the origin remote.

## Arguments and modes

`/shippediduda [green|auto|draft|cleanup] [#PR] [extra guidance]`

- **Mode**: the first word if it is exactly a mode, else `green`.
- **PR**: the next word if it is `#123` or a number, whoever authored it. Else the current branch's open PR. Else this run opens one.
- **Guidance**: the rest.

| Mode    | Runs       | Ends                                                                                        |
| ------- | ---------- | ------------------------------------------------------------------------------------------- |
| `green`   | steps 1–8  | a ready PR: checks green, feedback handled, every thread resolved — or a named blocker        |
| `draft`   | steps 1–7  | a draft PR pushed (an existing PR keeps its draft/ready state); no waits                      |
| `auto`    | steps 1–10 | the PR squash-merged, its issues closed, `<default>` pulled — or a named blocker; worktree kept |
| `cleanup` | step 11    | a merged PR's worktree, branch and dev servers removed, or kept with a reason                 |

**Invoking `/shippediduda` is the explicit shipping request.** It authorizes the commit, push, PR, and all step 8 does to get green: fix commits, merging `<default>` in, review replies, resolving threads. `auto` adds the squash merge, closing its issues and pulling the main checkout. **No mode but `cleanup` removes the worktree**, its branch or dev servers: the user may `/retro note` first. Naming an existing PR authorizes all of this on it. Deployment, production changes and any other PR stay unauthorized.

**Bound the loop** (steps 8–9). A blocker, the third failed round on one cause, or the sixth round overall stops the run as a named blocker: what was tried, the next step. Rounds are CI rounds. **Review is never a loop**: one agent review of the whole branch (step 4) and one review bot pass (8.1) per PR, each followed by one pass of fixes. `verify_gate` also reads that fix: fix a real defect it finds there, dismiss the rest. A finding a second fix can't settle is a blocker for the user: the plan was wrong earlier.

Resolve once: `<default>` from `git symbolic-ref refs/remotes/origin/HEAD`; owner and repo from `git remote get-url origin`. `<default>` itself is never shipped from.

## 1. Pick the PR

- **New PR**: none named, the current branch has no open PR, isn't `<default>`, and holds this task's work.
- **Existing PR**: `forge pr view <n> --json number,url,headRefName,baseRefName,state,isDraft,author`. Base must be `<default>`; merged or closed ends the run. Work in the worktree holding `headRefName`, creating it with the repo's worktree tool if missing.

## 2. Work out what belongs to the task

Others may have left changes in this worktree. Classify every path in `git status --short` and `git diff` as **this task** or **not**.

- Stage by path. Never `git add -A`, `git add .` or `git commit -a`.
- List each excluded path with its reason. Can't tell whose it is: ask.
- Never commit secrets, `.env*`, credentials or build output.

An existing PR with no local changes skips to step 7; a draft that green or auto will mark ready goes to step 4.

## 3. Branch

New PR only: the branch's unmerged work must be this task alone. `git log --oneline <default>..HEAD` shows other work → branch off `<default>`. A squash-merged commit isn't unmerged work; `git diff --name-only HEAD <default>` empty means the switch touches no files.

## 4. Verify the change

Push only once the gate passes, in every mode. The repo's docs and CI say which checks cover the change.

The pass counts for one exact state, so call the gate last: first make every edit (step 5's doc fixes, step 6's commit and its deletion of resume docs) and, for a new PR or a draft green or auto will mark ready, merge `<default>` in (step 7's merge). Open or ready the PR only for the state it passed; any later change needs the gate again. On an open PR every fix, and every merge that touched its files, passes the gate before its push; the gate picks the check.

While fixing, run the tests of the piece. Fix root causes; never skip or loosen a check. Write the PR body while slow checks run.

- Where the harness provides a `verify_gate` tool (Pibbi), call it and wait, and run no checks of your own first. It runs checks and reviews itself. Its reviewers read the whole branch once: fix every real finding (or dismiss it with a reason) and call it again until it says go ahead; later calls review only what changed since that review, tests and docs included (one reviewer, more over the repo's `rereviewLines` of non-test code, 150 by default). Its report says which check ran and who read what.
- Without `verify_gate`, keep the same order: the repo's targeted check (none named: the full check, what CI runs, in every round), then a review of the whole branch for **test** (checks pass), **correctness** (logic, edge cases, lines not needed) and **spec** (repo standards, does what was asked), in parallel subagents where you have them; after each fix, that check and a review of the fix; with no finding open, the full check once on exactly what will be pushed (red → fix, review the fix, run it again). A branch in the strict group (production, databases, login and access, secrets, data deletion) gets the full check in every round. On an open non-draft PR whose branch passed the full check, a fix needs only the targeted check and its review. Record wrong findings with the reason.

The gate passes when `verify_gate` says go ahead, or without it when the check this order asks for is green and no real finding is open. A failure outside the task (broken `<default>`, flaky test) gets its own commit when the fix is small and clearly right; else ask before widening the PR.

## 5. Find the issues this closes

Match against `forge issue list --state open`. Fully resolved → `Fixes #N` in the body, so **the merge closes it**. Advanced only → `Part of #N`.

Also fix the trackers the work makes wrong:

- A tracker issue this completes (`ready-for-human`, `ready-for-agent`): move durable guidance to its README or runbook, close it via the PR body. Rollout steps the change adds go in a new human issue.
- **Post-deploy label.** Look in `forge label list` and the tracker docs for a label marking steps that wait on a release (e.g. `after-prod-deploy`). Each rollout issue needing this change live gets it (`forge issue edit <N> --add-label <label>`) in the documented format. Steps needing no release (hand-applied manifests, console settings) don't get it. Open it once the PR exists (step 7), so it names the PR.
- A README or AGENTS.md claim the change makes wrong.

Report what you linked, or that you found none.

## 6. Commit

Conventional subject, PR reference where it fits. The body says what changed and why, not which files. One commit per coherent change; unrelated refactors go elsewhere.

Shipping to `<default>` finishes the work: delete every resume or handoff doc it left under `docs/wip/` in this commit (`git ls-files docs/wip`), and the doc `handoff_session` committed at the repo's `pibbi.handoff.path`, or one a session moved into the branch from the default branch.

## 7. Push and open or update the PR

**Merge `<default>` first** for a new PR or a draft to be marked ready (before step 4's gate), and on an open PR in green or auto (draft mode pushes without it; the PR shows any conflict): `git fetch origin <default> && git merge origin/<default>`. Merge, never rebase, a published branch. A conflict → [`FAILURES.md`](FAILURES.md#conflicts). A changed lockfile → run the repo's install before any check.

After any merge commit, check it against the PR's own files: `git rev-parse -q --verify HEAD^2 >/dev/null && git diff --name-only HEAD^1 HEAD | grep -qxFf <(git diff --name-only origin/<default>...HEAD^1)`. If it exits 0, the merge touched this PR's own files: pass step 4's gate again before pushing. Non-zero: no new gate call is due.

**Overlap check** (new PR only). Parallel sessions have shipped the same fix twice.

1. This branch's files: `git diff --name-only origin/<default>...HEAD`.
2. Open PRs: `forge pr list --state open --limit 100 --json number,title,headRefName,files`, minus this branch's own PR.
3. PRs merged in the last day: `forge pr list --state merged --limit 100 --search "merged:>=$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)" --json number,title,files,mergeCommit`. A PR counts when this fails: `git merge-base --is-ancestor <mergeCommit.oid> "$(git rev-list --first-parent HEAD --not origin/<default> | tail -1)^"`. One merged before the fork is work this branch builds on.
4. Intersect the file lists, ignoring `CHANGELOG.md` and lockfiles.
5. Per shared file, compare `git diff -U0 origin/<default>...HEAD -- <file>` hunks against that file's in `forge pr diff <n>`. In Markdown, name each hunk's heading section.

Hunks that overlap or lie within 3 lines are a blocker; sharing a section alone is not. On a blocker, do not create the PR; report the overlapping PR numbers, titles, files and hunks for the user to decide. A shared file with hunks apart is a **note** for the report (PR numbers, files and sections), and the run goes on without asking.

**Push.** Wherever a merge of `<default>` is due above, push only through the push gate, in one call: `ok=; for i in 1 2 3 4; do e=$(git fetch origin <default> 2>&1) && ok=1 && break; echo "$e" >&2; case $e in *"cannot lock ref"*) sleep $((i*2));; *) break;; esac; done; [ -n "$ok" ] && git merge-tree --write-tree HEAD origin/<default> >/dev/null && ! git diff --no-renames --name-only HEAD...origin/<default> | grep -xFf <(git diff --no-renames --name-only origin/<default>...HEAD) >/dev/null && git push -u origin HEAD`. When the fetch fails with `cannot lock ref` (parallel sessions racing on one repo's refs), the gate retries it up to four times, 2 s longer each wait. A `<default>` that moved without touching the branch's files and without a conflict needs no merge. Non-zero pushed nothing: `<default>` conflicts or touched the branch's files (merge again, pass step 4's gate again), the fetch failed (rerun), or the push was rejected (network → rerun; remote ahead → blocker); never push the branch another way. Only the user overrides it.

- **New PR**: `forge pr create` against `<default>`, `--draft` in draft mode. Add no labels.
- **Existing PR**: `forge pr edit <n> --body-file …` if the body is now wrong. Green and auto mark a draft ready (`forge pr ready <n>`).
- **Rollout issue** (step 5): open it now, link it under Follow-ups.

**Draft mode ends here**: step 12.

### The PR body

Short and dense:

1. **Issues**: the `Fixes` / `Part of` lines.
2. **What changed and why**: a sentence or two, the smallest view that carries it (file tree, API list), surprising behaviour changes.
3. **Follow-ups**: only required work this PR leaves undone.

No preamble, no "None", no verification section.

## 8. Bring the PR green

**Done means: all checks green on the PR head, the review bot (8.1) is done, and — only when feedback exists — zero unresolved threads and no `CHANGES_REQUESTED`.** Each wait is one bounded wait, never a polling loop of `sleep` or watch rounds. The harness may abort a call past 5 minutes, so long waits run detached and you check in, in calls of at most 5 minutes.

1. **CI.** Confirm the forge answers: `for i in 1 2 3 4 5 6; do forge api zen >/dev/null && break; [ $i -lt 6 ] && sleep 30; done` (non-zero after six misses: blocker). Then herr-nilsson's `ci-watch.sh` waits for CI in one background job: it watches the checks of the PR's current head (it waits for the PR to show a head just pushed, and starts over when the head moves), reports green only once every check and run on it has finished (a cancelled check that no later run replaced is red), and writes the exit code to `/tmp/ci-<n>.exit` (0 is green, 1 red: a check failed or was cancelled; anything else unknown: 75 a failed forge call, 124 checks unsettled after 30 minutes) and gh's errors to `/tmp/ci-<n>.err`. Start it with `setsid nohup <skill dir>/../herr-nilsson/ci-watch.sh <n> >/dev/null 2>&1 &`. In a herdr pane running Pibbi's nilsson-inbox extension, end your turn then: its `ci #<n>: green`, `ci #<n>: red (exit 1): <error>` or `ci #<n>: unknown (exit <rc>): <error>` mail wakes you. Without that extension's wake (outside herdr, a subagent or headless run, whose pane's mail goes to its parent session, or a harness without the extension, such as one relying on `mail.sh stop-hook`), start it with `env -u HERDR_PANE_ID setsid nohup <skill dir>/../herr-nilsson/ci-watch.sh <n> >/dev/null 2>&1 &` instead, then check in with `<skill dir>/../herr-nilsson/ci-watch.sh --wait <n>` until it prints the exit code and gh's errors: each call returns within 270 s and exits 3 while there is no result for the current head. Silent means the watch is still running; a line on stderr says a result is for an older head (after a push, start a new watch if none is running) or the head could not be looked up. Anything but green → [`FAILURES.md`](FAILURES.md#ci).
   **Review bot.** If the repo's docs describe a bot reviewing outside the required checks, wait (one bounded wait) for its review of the PR head SHA, requesting one the documented way if none exists. Still none: blocker. The bot is done after its first review, whatever the bot does on later pushes: after a fix push, neither wait for nor request another review (no label, no reviewer request, no manual workflow dispatch, which forces a re-review). Comments it posts on its own later are still collected and settled in that pass.
2. **Collect every comment.** Feedback lives in four places:
   - top-level: `forge pr view <n> --json comments`;
   - reviews: `forge pr view <n> --json reviews`;
   - threads, with every inline comment: `forge pr threads <n> --all`.
3. **Verify, fix, reply.** Judge each finding against the code: real, or wrong with evidence. Don't ask the user.
   - **fix it** when it is real, scoped to what it asks;
   - **never change code for a wrong one**: a wrong claim gets a reply, not a commit;
   - **reply** with the change and its commit, or the evidence. List dismissed findings in the report.
   - Pass step 4's gate on the fixes first. Push the fixes, in their own call, before replying or resolving: a hook blocks both while the branch is ahead of its pushed copy.
4. **Resolve every thread.** `forge pr threads <n>` lists the unresolved ones, each with its `id`, `path`, `line`, `isOutdated` and comments. Resolve each addressed thread, outdated ones included, replying first to a question:

   ```bash
   forge pr reply <thread-id> --body "<answer>"
   forge pr resolve <thread-id>
   ```

   A comment needing the user's decision stays unresolved, named as a **blocker**. One named blocker beats a false all-clear.
5. **Prove it.** Rerun `forge pr threads <n>`: no thread beyond named blockers, else back to 3. Then one CI wait after the last push.

Each pass through 1–5 is a round. **Green mode ends here**: step 12.

## 9. Check the merge gate (auto)

Re-check right before merging. Every line holds for one head SHA (`forge pr view <n> --json headRefOid,isDraft,state,mergeable,mergeStateStatus,reviewDecision`):

- Open, not a draft.
- **CI green**: `forge pr checks <n>` shows no `fail`, `pending` or `cancel` (`skipping` is fine). A network error is retried as in [`FAILURES.md`](FAILURES.md#ci), never read as a state.
- **Zero unresolved threads** (8.4), no named blockers.
- **No unhandled feedback** (8.2); `reviewDecision` isn't `CHANGES_REQUESTED`.
- **Review bot**: the review bot (8.1) is done.
- `mergeable` is `MERGEABLE`, `mergeStateStatus` is `CLEAN` or `HAS_HOOKS`.

A failing line → [`FAILURES.md`](FAILURES.md#merge-gate), then check again. Each gate round counts.

## 10. Merge (auto)

1. **Merge.**

   ```bash
   message=$(forge pr squash-message <n>) && [ -n "$message" ] &&
   forge pr merge <n> --squash --match-head-commit <headRefOid> --subject "${message%%$'\n'*}" --body-file - <<<"${message#*$'\n\n'}"
   ```

   A message that cannot be read or is empty → stop and report it: the default quotes the commits, and a `[skip ci]` in one skips CI on `<default>`. Squash disallowed (`forge repo view --json squashMergeAllowed`) → the allowed method, without the message. A refusal means a push landed after the gate: back to step 9. No `--delete-branch`: it checks out `<default>` in the main checkout. Done when `state` is `MERGED`.

2. **Issues.** Every `closingIssuesReferences` issue is closed; close any the merge left open with `forge issue close <N> --comment "Fixed by <merge commit URL>"`. Other referenced issues close only if fully resolved, else get a progress comment. A post-deploy issue stays open, merge commit filled in.
3. **Main checkout** (first in `git worktree list`). Clean and on `<default>` → `git -C <main checkout> pull --ff-only`; else leave it and say so.

The worktree, branch and dev servers stay: only `cleanup` removes them.

## 11. Clean up (cleanup)

Only this step runs, with the repo's worktree tool: follow [`CLEANUP.md`](CLEANUP.md).

## 12. Report

- PR URL and mode; in auto, the merge commit or the blocker, what was tried and the next step;
- files committed, and files left behind with why;
- on an existing PR, the `<default>` merge result;
- every finding and comment, and what it got: `<commit>` or the reasoned reply;
- issues linked; in auto, closed or commented;
- checks run (failures and fixes, any skipped), final CI (pending in draft) and any check CI ran that the local one did not;
- unresolved threads and blockers;
- overlap notes (step 7);
- the fix commits the review bot (8.1) did not review;
- in auto, the main checkout pull, and that the worktree stays for `/retro note` until `/shippediduda cleanup #<n>`;
- in cleanup, the removal or why it was kept.
