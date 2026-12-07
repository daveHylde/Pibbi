---
name: autoship
description: "Ship the task end to end: PR, green CI, every review finding fixed, squash-merge at the gate, or stop on a blocker."
argument-hint: "[extra guidance]"
disable-model-invocation: true
---

**Local wins:** if the current repo has `.agents/skills/autoship/SKILL.md`,
read it and follow it instead of this file — stop reading here.

Take this task's work from its worktree to the default branch in one run. Follow any extra guidance the user gave.

**Invoking `/autoship` authorizes** the commit, the push, the PR, fix commits and pushes, review replies, resolving
threads, and squash-merging this one PR. Deployment, production changes, closing issues by hand, merging any other PR,
force-pushing and removing the worktree stay unauthorized.

**Done means: the PR is merged, or it is open with the named blocker that stopped the merge.**

## 1. Commit only this task

Read `git status --short` and `git diff` (staged and unstaged); classify every path as **this task** or **not**.
Stage with `git add <path> …`, never `-A`, `.` or `commit -a`; leave the rest unstaged and list each excluded path
with the reason. Keep secrets, `.env*` and credentials out. When you cannot tell whose change a path is, ask.

Commit in the style of `git log --oneline -10`; the body says what changed and why. Ship from a branch whose only
unmerged work is this task — never from the default branch itself.

Done when every changed path is committed as this task or listed as excluded with a reason.

## 2. Verify, push, open the PR

1. `git fetch origin && git merge origin/<default>` (no rebase). Resolve conflicts keeping both sides' intent;
   regenerate lockfiles and generated files rather than hand-merging them.
2. When the `verify_gate` tool is available (Pi), call it with the worktree path and wait; it runs the repo's checks
   and the review on the merged result (plus the repo's prove-it-works skill, if configured), so do not run them
   yourself first. On failures or findings, fix the real ones, commit, and call it again until it passes; a
   prove-it-works FAIL is a failing check, never dismissed; if it reports NOT VERIFIED or stops after its round limit, do not
   push: stop with that as the named blocker. Without `verify_gate`, run the repo's own checks (its `AGENTS.md`, CI
   workflow, or package scripts: lint, build, test) on the merged result; on failure, fix the root cause, commit,
   rerun until green.
3. Push, then `gh pr create` **ready for review** (not draft) against the default branch. Write the body by the `pr`
   skill (`~/.agents/skills/pr/SKILL.md`); add `Fixes #N` for each open issue this fully resolves
   (`gh issue list --state open`), so the merge closes it.

Done when the PR exists and its URL is known.

## 3. Bring it green

Each wait is one bounded background wait (`timeout`), never a polling loop of tool calls.

1. **CI.** `timeout 1800 gh pr checks <n> --watch --fail-fast --interval 30`. "No checks reported" right after
   creating the PR: wait a minute and rerun. On failure read `gh run view <run> --log-failed`, reproduce locally, fix,
   commit, push, wait again. An unrelated flaky failure gets one `gh run rerun <run> --failed`; failing again is a
   blocker.
2. **Reviews.** When the repo has an automated reviewer (a bot review that showed up on recent merged PRs, or a
   review workflow in `.github/workflows`), wait for it to post on this PR; a run that keeps failing is a blocker.
3. **Findings.** Collect `gh pr view <n> --json reviews,comments` and
   `gh api repos/{owner}/{repo}/pulls/<n>/comments --paginate`. Check each finding against the code: fix the right
   ones, reply with evidence to the rest, then resolve every thread (ids from the `reviewThreads` GraphQL connection):

   ```bash
   gh api graphql -f query='mutation($t:ID!){resolveReviewThread(input:{threadId:$t}){thread{isResolved}}}' -f t=<id>
   ```

   A decision only the user can make stays unresolved as a named blocker. Push fixes, then one more CI wait.

Done when CI is green on the head, expected reviews have posted, and every thread is resolved or a named blocker.

## 4. Merge gate

Re-check right before merging. Every line must hold for one head SHA
(`gh pr view <n> --json headRefOid,isDraft,state,mergeable,mergeStateStatus,reviewDecision`):

- Open and not a draft.
- `gh pr checks <n>` shows no `fail`, `pending` or `cancel` (`skipping` is fine).
- Zero unresolved threads, no named blockers, no new unhandled comments, `reviewDecision` not `CHANGES_REQUESTED`.
- `mergeable` is `MERGEABLE`, `mergeStateStatus` is `CLEAN` or `HAS_HOOKS`.

| Gate state                                           | Action                                                      |
| ---------------------------------------------------- | ----------------------------------------------------------- |
| CI pending                                           | one bounded wait (3.1)                                      |
| CI failing, or `UNSTABLE`                            | 3.1                                                         |
| New comments, unresolved threads                     | 3.3                                                         |
| `BEHIND` or `DIRTY`                                  | 2.1–2.2, push, one CI wait                                  |
| `UNKNOWN` (GitHub still computing)                   | re-query after a minute; still unknown after 5 is a blocker |
| `BLOCKED` (required approval or rule you can't meet) | blocker                                                     |

**Bound the loop.** A blocker, the third failed round on the same cause, or a sixth gate round overall stops the run:
report the blocker with what was tried and the next step.

Done when every gate line holds for one head SHA.

## 5. Merge

```bash
gh pr merge <n> --squash --match-head-commit <headRefOid>
```

When the repo disallows squash (`gh repo view --json squashMergeAllowed`), use the allowed method (`--merge` or
`--rebase`). `--match-head-commit` refuses the merge if a push landed after the gate; then go back to 4 (counts as a
gate round). Leave out `--delete-branch`: it checks out the default branch here, which the main worktree holds.

Done when `gh pr view <n> --json state,mergeCommit` shows `MERGED`. Then fast-forward the main checkout when it is
clean and on the default branch (`git -C <main checkout> pull --ff-only`), and follow any post-merge step the user's
`AGENTS.md` requires (e.g. reinstalling a local binary); otherwise say what you left.

## 6. Report

The PR URL and merge commit (or the blocker, what was tried, and the next step), committed and excluded files, every
review finding and what it got, CI rounds (each failure and its fix), and the issues the merge closed.
