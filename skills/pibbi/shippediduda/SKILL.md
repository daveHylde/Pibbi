---
name: shippediduda
description: "Ship it: ready PR, green checks, feedback handled, squash-merge — or a named blocker. Modes: green|auto|draft|cleanup."
argument-hint: "[green|auto|draft|cleanup] [#PR] [extra guidance]"
disable-model-invocation: true
---

Launch the work this task produced as a PR against the repo's default branch, from the worktree it was produced in, and
follow any extra guidance the user gave.

Zero-config: PR labels are the repo's own business; a repo's review bot is a required check the CI wait covers, or one its own docs describe, which step 8 waits on;
the repo identity comes from the origin remote, never from anything written here.

## Arguments and modes

`/shippediduda [green|auto|draft|cleanup] [#PR] [extra guidance]`

- **Mode** is the first word only when it is exactly `green`, `auto`, `draft` or `cleanup`; otherwise the mode is `green`.
- **PR**: the next word (the first, when no mode was given), when it is `#123` or a bare number, picks an existing PR,
  whoever authored it. Without one, the current branch's open PR is the existing PR; with none, this run opens a new one.
- **Guidance**: every remaining word.

| Mode    | Runs       | Ends                                                                                        |
| ------- | ---------- | ------------------------------------------------------------------------------------------- |
| `green`   | steps 1–8  | a ready PR: all checks green, feedback handled, every thread resolved or a named blocker      |
| `draft`   | steps 1–7  | a draft PR pushed (an existing PR keeps its draft/ready state); no waits                      |
| `auto`    | steps 1–10 | the PR squash-merged, its issues closed, `<default>` pulled — or a named blocker; worktree kept |
| `cleanup` | step 11    | a merged PR's worktree, branch and dev servers removed, or kept with a reason                 |

**Invoking `/shippediduda` is the explicit shipping request.** It authorizes the commit, the push, the PR, and everything
step 8 does to bring it green: fix commits and pushes, merging the default branch into the branch, review replies,
resolving review threads. `auto` adds squash-merging this PR, closing its issues and pulling the main checkout
(step 10). **No mode but `cleanup` removes the worktree, its branch or its dev servers**: the user may run `/retro` on
the session first, so local cleanup is its own explicit run, `/shippediduda cleanup`. Naming an existing PR authorizes
all of that on it, merge included. Deployment, production changes
and any other PR stay unauthorized.

**Bound the loop** (green and auto, steps 8–9): a blocker, the third failed round on one cause (the same check or finding
returning), or the sixth round overall stops the run. Report it as the blocker with what was tried and the next step,
rather than pushing another fix. These rounds are CI rounds. **Review is never a loop**: one agent review (step 4)
and the review bot (8.1) per PR, each followed by one pass of fixes. A finding that one pass cannot
settle is a named blocker for the user: it means the plan was wrong earlier, and another review round won't fix that.

Resolve the repo's **default branch** once from the origin remote
(`git symbolic-ref refs/remotes/origin/HEAD`) and call it `<default>`; resolve **owner** and **repo** once from
`git remote get-url origin` (strip the `.git`). The default branch itself is never a ship base.

## 1. Pick the PR

- **New PR**: none named and the current branch has no open PR (`gh pr view --json number,state` fails or is not
  `OPEN`); the current branch is not `<default>` and holds this task's work.
- **Existing PR**: `gh pr view <n> --json number,url,headRefName,baseRefName,state,isDraft,author`. The base must be
  `<default>`; a merged or closed PR ends the run with a note. Work in the worktree holding `headRefName`
  (`git worktree list`); when there is none, create or switch to it with the repo's worktree tool (never raw
  `git worktree` where a tool is configured) and work at the path it returns.

Done when you know the PR (or that one is to be created) and stand in its branch's worktree.

## 2. Work out what belongs to the task

Another agent, an editor or an earlier task may have left changes in this worktree.

- Read `git status --short` plus `git diff` (staged and unstaged) and classify every path as **this task** or **not**.
- Stage explicitly: `git add <path> …`. Never `git add -A`, `git add .` or `git commit -a`: they sweep in other
  people's work.
- Leave everything unrelated unstaged and list each excluded path with the reason. When you cannot tell whose change
  it is, ask.
- Keep out of the commit: secrets, `.env*`, credentials, and anything the repo treats as build output rather than
  source.

An existing PR with no local task changes (a dependency bump, review fixes only) skips to step 7: there is no local
diff for the verify gate, so CI and step 8 are its checks.

Done when every changed path is either staged as this task or listed as excluded with a reason.

## 3. Branch

Ship from a branch whose only unmerged work is this task (new PR only; an existing PR keeps its branch).

- `git log --oneline <default>..HEAD`: when the branch carries commits that are not this task, branch off `<default>`
  instead of stacking on it.
- A commit already squash-merged upstream is not unmerged work. Before switching branches run
  `git diff --name-only HEAD <default>`: empty means the trees match and the switch changes no files, which is safe
  even while another process writes to the worktree.

## 4. Verify the change (the verify gate)

Push only once the gate passes, in every mode. The repo's own docs (its `AGENTS.md`, CI workflows, package scripts)
say which checks cover the change.

1. **Checks.** Run the tests covering the change plus the affected lint/build. On failure, fix the root cause and
   rerun until green; never skip, disable or loosen a check to get there. Write the PR body while the slow ones run.
2. **Review.** Once green, stage the task's paths (step 2).
   - Where the harness provides a `verify_gate` tool (Pibbi), call it and wait: it runs the repo's checks and the
     test, correctness and spec reviews on the branch diff, so do not run them yourself first. Its reviewers run once
     per branch, the one review round: fix every real finding (or dismiss it with the reason) and call it again; later
     calls rerun only the checks.
   - Without `verify_gate`, run independent test, correctness and spec review on the staged diff
     (`git diff --cached`) before the PR — in parallel where the harness has subagents, each from a fresh read of the
     diff; otherwise in turn, yourself. **Test**: the checks above pass for this diff. **Correctness**: logic, safety,
     edge cases, lines not needed. **Spec**: the repo's documented standards, and whether the diff does what the task
     asked. Fix every finding you judge real and rerun the checks it touches; record a finding you judge wrong, with
     the reason, for the report.

The gate passes when the checks are green and no real finding is open. A failure outside this task's scope (broken
`<default>`, unrelated flaky test, missing local service) is still fixed, in its own commit, when the fix is small and
clearly correct; otherwise ask before widening the PR.

## 5. Find the issues this closes

Match the work against `gh issue list --state open`. For each issue this change fully resolves add `Fixes #N` to the PR
body, so **the merge closes it**; an issue the change only advances gets `Part of #N`, which leaves it open.

Also fix the repo's own trackers the work makes wrong, in its triage vocabulary (Matt Pocock's `ready-for-agent` /
`ready-for-human` where the repo uses it):

- A tracker issue this change completes (a `ready-for-human` / `ready-for-agent` issue, say): move durable guidance to
  its owning README or runbook, then close it (`Closes #N` in the PR body for code work). Remaining rollout steps the
  change adds go in a new issue for a human, linked from the PR.
- **Post-deploy label.** Check `gh label list` and the repo's issue-tracker docs for a label marking steps that wait on
  a production release (e.g. `after-prod-deploy`). When the repo has one, every rollout issue this run opens or
  updates whose steps need this change live gets it (`gh issue edit <N> --add-label <label>`), with the body format
  the repo documents for it (typically a first line naming the PR the steps wait on, and pre-deploy checks under their
  own heading). Steps that need no release (hand-applied manifests, console settings) do not get it. Open such an
  issue once the PR exists (step 7), so it can name the PR, then link it from the PR body.
- A README or AGENTS.md claim the change makes incomplete or wrong.

Report the issues you linked, or say plainly that you found none.

## 6. Commit

Conventional subject (`fix:`, `feat:`, `chore:`, `docs:`, `test:`, `refactor:`) with the PR reference where
applicable. The body explains what changed and why, not a file listing. One commit per coherent change; unrelated
refactors go elsewhere.

Shipping to `<default>` finishes the work: delete every resume or handoff doc it left under `docs/wip/` in this
commit (`git ls-files docs/wip`). That is the branch's own `RESUME.md` (at `docs/wip/<branch, / → ->/`), the ticket
docs a spec branch merged in, and a doc `handoff_session` committed at the repo's `pibbi.handoff.path`.

## 7. Push and open or update the PR

**Merge `<default>` first** on an existing PR in green or auto (draft mode on another existing PR pushes without it,
and the PR shows any conflict): `git fetch origin <default> && git merge origin/<default>`. A published branch keeps
its history, so merge rather than rebase. On a conflict, follow [`FAILURES.md`](FAILURES.md#conflicts). When the
merge changed a lockfile, run the repo's install before any check: stale dependencies fail checks for reasons the
branch never had. Every merge of `<default>` in this step that made a merge commit (not "Already up to date") is then
checked against this PR's own files, once the merge commit exists (after any conflict is resolved and committed):
`git rev-parse -q --verify HEAD^2 >/dev/null && git diff --name-only HEAD^1 HEAD | grep -qxFf <(git diff --name-only origin/<default>...HEAD^1)`.
It compares the files the merge brought in with the files the PR changed before it, from the merge commit's parents,
so it holds in a fresh shell. When it exits 0, the merge touched this PR's own files: rerun the repo's check before
pushing (call `verify_gate` again where it exists, which then reruns only the checks; else step 4's checks), since a
clean merge can still break them. A non-zero exit means no overlap, and the push goes ahead. A branch that conflicts with latest `<default>` is never pushed,
and the push below is gated so a `<default>` that moved meanwhile stops it.

**Overlap check** (new PR only). Parallel sessions have shipped the same fix twice, so before creating the PR
compare this branch with the others:

1. This branch's files: `git diff --name-only <default>...HEAD`.
2. Open PRs: `gh pr list --state open --limit 100 --json number,title,headRefName,files`, leaving out this branch's
   own PR (`headRefName` equal to this branch).
3. PRs merged in the last 24 hours:
   `gh pr list --state merged --limit 100 --search "merged:>=$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)" --json number,title,files,mergeCommit`,
   keeping only those merged after this branch forked. The fork point is the parent of the branch's oldest
   first-parent commit, so a later merge of `<default>` does not move it:
   `fork=$(git rev-list --first-parent HEAD --not origin/<default> | tail -1)^`; a PR counts when
   `git merge-base --is-ancestor <mergeCommit.oid> $fork` fails. One merged before the fork is work the branch
   builds on, not a duplicate.
4. Intersect the file lists, ignoring shared append-only files: `CHANGELOG.md` and lockfiles (`*.lock`,
   `*-lock.json`, `*-lock.yaml`).
5. For each shared file, compare changed line ranges: this branch's hunks from `git diff -U0 <default>...HEAD -- <file>`
   against the other PR's hunks for that file in `gh pr diff <n>` (the `-start,count` side of each `@@` header). For
   a Markdown file, also name the heading section each hunk falls under (the nearest `#` heading above it), for the
   note.

Hunks that overlap or lie within 3 lines of each other are a blocker, whatever their sections; sharing a section
alone is not. On a blocker, do not create the PR; report the overlapping PR numbers, titles, files and hunks to the user, who decides
whether this work duplicates theirs. A shared file whose hunks are all apart is a **note** for the report (PR
numbers, files and sections), and the run goes on without asking.

Then push. Wherever this step merged `<default>`, push only through the gate, in one call:
`git fetch origin <default> && git merge-base --is-ancestor origin/<default> HEAD && git push -u origin HEAD`.
A non-zero exit pushed nothing: `<default>` moved (merge again, then rerun the gate), the fetch failed (rerun it), or
the push itself was rejected (read its error: a network error is rerun, a remote branch ahead of yours is a blocker);
never push the branch another way. Only the user overrides it, by asking to push this branch behind `<default>`.
Then:

- **New PR**: `gh pr create` against `<default>`, adding `--draft` in draft mode. The PR's labels are the repo's own
  business; do not add any.
- **Existing PR**: update the body with `gh pr edit <n> --body-file …` when this run changed what it says. In green
  and auto, a draft is marked ready with `gh pr ready <n>`; draft mode leaves its state as it is.
- **Rollout issue** (step 5): open or update it now that the PR number is known, labelled and formatted as step 5
  says, and add its link to the PR body's Follow-ups.

**Draft mode ends here**: go to step 12.

### The PR body

Short and dense, for humans and agents alike; it says only what changed and what was fixed:

1. **Issues first**: the `Fixes #N` / `Part of #N` lines from step 5; omit when there are none.
2. **What changed and why**: one or two sentences, then the smallest view that carries it (a diff-style file tree, a
   short API list), then any behaviour deltas a reviewer would not expect.
3. **Follow-ups**: only when this PR leaves required work undone (backend, deployment, production steps).

Every section present has content: no preamble, no "None" filler, no verification section (checks that ran go in your
report to the user).

## 8. Bring the PR green

**Done means: all GitHub checks are green on the PR head, the review bot (8.1) is done, and — only when feedback exists — zero unresolved threads and no `CHANGES_REQUESTED`.** A PR with
no feedback ships straight after its checks and that review. Each wait is one bounded wait, never a polling loop
of `gh` calls. A single tool call that blocks longer than 5 minutes can be aborted by the harness, so a longer
wait runs detached and you check in on it in calls of at most 5 minutes.

1. **CI.** Confirm GitHub answers first: `for i in 1 2 3 4 5 6; do gh api zen >/dev/null && break; [ $i -lt 6 ] && sleep 30; done`;
   it exits non-zero when the sixth try gets no answer, which is a blocker. Then start the watch detached, keeping
   gh's errors and exit code. It first waits (3 minutes at most) for a CI run on the PR head: a watch started before
   the new head's checks register reads the previous head's and can pass while CI is still pending.
   `rm -f /tmp/ci-<n>.exit /tmp/ci-<n>.err; (head=$(gh pr view <n> --json headRefOid --jq .headRefOid 2>>/tmp/ci-<n>.err) || { echo 1 >/tmp/ci-<n>.exit; exit; }; for i in $(seq 18); do [ -n "$(gh run list --commit "$head" --limit 1 --json databaseId --jq '.[].databaseId' 2>>/tmp/ci-<n>.err)" ] && break; sleep 10; done; for j in $(seq 7); do timeout 1800 gh pr checks <n> --watch --fail-fast --interval 30 >/dev/null 2>/tmp/ci-<n>.try; rc=$?; grep -q 'no checks reported' /tmp/ci-<n>.try && [ $j -lt 7 ] || break; sleep 10; done; cat /tmp/ci-<n>.try >>/tmp/ci-<n>.err; echo $rc >/tmp/ci-<n>.exit) >/dev/null 2>/dev/null &`
   and check in with `for i in $(seq 30); do [ -f /tmp/ci-<n>.exit ] && break; sleep 10; done; cat /tmp/ci-<n>.exit /tmp/ci-<n>.err 2>/dev/null`
   until the exit file exists (exit 0: green). These check-ins are one wait, not rounds. gh says "no checks reported"
   for a while after the run registers and before its checks do, so the watch retries that one message for a minute.
   Any other ending — a failed check, a network error, "no checks reported" after that minute, a timeout — goes to
   [`FAILURES.md`](FAILURES.md#ci); its retries and fixes are rounds under **Bound the loop**.
   **Review bot.** When the repo's docs or workflows describe a review bot that posts outside the required checks,
   CI green is not enough: wait (one bounded wait) for its review of the PR head SHA. When the PR has no review yet
   and the docs name a way to request one, request it that way; still none after the wait is a blocker. The bot is
   done after its first review, whatever the bot does on later pushes: after a fix push, neither wait for nor
   request another review (no label, no reviewer request, no manual workflow dispatch, which forces a re-review);
   report the fix commits as unreviewed by the bot. Comments a bot posts on its own on a later head are still
   collected (2) and settled in that same pass.
2. **Collect every comment.** Reviewers leave feedback in four places; a missed one is how threads stay unresolved:
   - top-level PR comments: `gh pr view <n> --json comments` (`--comments` cannot take `--json`);
   - inline review comments: `gh api repos/{owner}/{repo}/pulls/<n>/comments --paginate`;
   - reviews, including bodies with no inline comment: `gh api repos/{owner}/{repo}/pulls/<n>/reviews --paginate`;
   - threads and their resolution state: the query in 4.
3. **Verify, fix and reply.** Check each finding against the code and give it a verdict: real, or wrong with the
   evidence. Do not ask the user. For each comment, in order:
   - **fix it** when it is real, scoped to what it asks;
   - **never change code for a wrong one**, even when the fix looks harmless: a wrong claim gets a reply, not a commit;
   - **reply** with what you changed and where (a commit reference), or with the evidence that the claim is wrong.
     Every comment gets one of the two; a "done" reply always points at a real change. List dismissed findings and
     their evidence in the report, so the user can overrule one.
   - Push the fixes, in their own call, before replying or resolving: a thread resolved against unpushed work is a
     lie, and a hook blocks a reply or resolve while the branch is ahead of its pushed copy.
4. **Resolve every thread** through GraphQL (`gh` has no stable verb for it; `owner` and `repo` come from the origin
   remote). List threads:

   ```bash
   gh api graphql --paginate -F owner=<owner> -F name=<repo> -F pr=<N> -f query='
   query($owner:String!,$name:String!,$pr:Int!,$endCursor:String){
     repository(owner:$owner,name:$name){
       pullRequest(number:$pr){
         reviewThreads(first:100,after:$endCursor){
           pageInfo{ hasNextPage endCursor }
           nodes{
             id isResolved isOutdated path line
             comments(first:100){ nodes{ databaseId author{login} body } }
           }
         }
       }
     }
   }'
   ```

   Resolve each unresolved thread you have addressed, `isOutdated: true` ones included; when the reviewer asked a
   question, reply first:

   ```bash
   gh api graphql -f query='
   mutation($id:ID!){ resolveReviewThread(input:{threadId:$id}){ thread{ isResolved } } }' \
     -F id=<THREAD_ID>
   ```

   **Blocker:** a comment that needs a decision only the user can make stays unresolved and is named in the report.
   A single named blocker beats a false "all clear".
5. **Prove it.** Re-run the thread query: the count of `isResolved: false` threads is zero apart from named blockers,
   otherwise back to 3. Then one CI wait (1) after the last push.

Each pass through 1–5 is a round under **Bound the loop**. **Green mode ends here**: go to step 12.

## 9. Check the merge gate (auto)

Re-check right before merging; a reviewer or CI may have moved since step 8. Every line must hold for one head SHA
(`gh pr view <n> --json headRefOid,isDraft,state,mergeable,mergeStateStatus,reviewDecision`):

- The PR is open and not a draft.
- **CI is green**: `gh pr checks <n>` shows no `fail`, `pending` or `cancel` (`skipping` is fine); a network error
  is retried as in [`FAILURES.md`](FAILURES.md#ci), never read as a state.
- **Zero unresolved threads** by the 8.4 query, and no named blockers.
- **No unhandled feedback**: re-collect comments and reviews (8.2); `reviewDecision` is not `CHANGES_REQUESTED`.
- **Review bot**: the review bot (8.1) is done.
- `mergeable` is `MERGEABLE` and `mergeStateStatus` is `CLEAN` or `HAS_HOOKS`.

When a line fails, act as [`FAILURES.md`](FAILURES.md#merge-gate) says and check the gate again.

Each gate round counts under **Bound the loop**. Done when every gate line holds for one head SHA.

## 10. Merge (auto)

1. **Merge.**

   ```bash
   gh pr merge <n> --squash --match-head-commit <headRefOid>
   ```

   When the repo disallows squash (`gh repo view --json squashMergeAllowed`), use the allowed method (`--merge` or
   `--rebase`). `--match-head-commit` makes GitHub refuse the merge when a push landed after the gate check; on that
   refusal go back to step 9 (a gate round). Leave out `--delete-branch`: it would check out `<default>` in the main
   checkout, which is already there. Done when `gh pr view <n> --json state,mergeCommit` shows `MERGED`.

2. **Issues.** Every issue in `gh pr view <n> --json closingIssuesReferences` is closed: confirm with
   `gh issue view <N> --json state`, and close one GitHub left open with
   `gh issue close <N> --comment "Fixed by <merge commit URL>"`. Every other issue the PR body references
   (`Part of #N`, a bare `#N`) is closed the same way only when this merge fully resolves it; otherwise it gets a
   progress comment naming the merge commit and what remains. A post-deploy issue (step 5) stays open with its label;
   when the repo's format names the merge commit, fill it in now.
3. **Main checkout.** Find it with `git worktree list` (first entry). When it is clean and on `<default>`,
   `git -C <main checkout> pull --ff-only`; otherwise leave it and say so.

Leave the worktree, its branch and its dev servers as they are: step 11 removes them, only in `cleanup` mode.

Done when the PR is merged and every issue is closed or commented as above.

## 11. Clean up (cleanup)

Cleanup mode runs this step only, with the repo's worktree tool: follow [`CLEANUP.md`](CLEANUP.md). Done when the
worktree is removed or kept with a reason.

## 12. Report

- the PR URL and mode; in auto, the merge commit, or the blocker that stopped the merge with what was tried and the
  next step;
- the committed files, and the files left behind with the reason;
- on an existing PR, the `<default>` merge result (clean, or what conflicted and how it was resolved);
- each review finding and every comment, and what it got: fixed in `<commit>`, or the reasoned reply;
- the issues linked, and in auto the issues closed or commented;
- the checks that ran (each failure and its fix, and any that did not run) and the final CI result, or CI pending in
  draft mode;
- the unresolved-thread count and any blocker;
- the overlap notes (step 7): shared files whose hunks were apart;
- the fix commits the review bot (8.1) did not review;
- in auto, the main checkout fast-forward or why it was skipped, and that the worktree stays for `/retro` until
  `/shippediduda cleanup #<n>`;
- in cleanup, the worktree removal or why it was kept.
