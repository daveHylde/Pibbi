---
name: spec-branch
description: "Deliver a spec as one squash-merged PR, tickets committed to its integration branch. Use for spec tickets or branches."
argument-hint: "[spec or ticket ref]"
---

# Spec branch flow

One PR, one notification and one deploy per spec. Each ticket lands as one commit pushed straight onto the spec's integration branch; there are no ticket PRs. The spec's single PR to `main` is what a human reviews, squash-merges and deploys.

This is the user's personal flow, not a repo rule. Apply it to the user's own specs only; never push to a spec branch someone else opened, and never add repo docs that require it. A ticket with no parent spec keeps the repo's normal flow (its own PR to `main`).

## Names

- **Spec branch:** `spec/<spec-id>-<slug>`. `<spec-id>` is the parent issue number (GitHub tracker), else the tracker key (`ABC-123`) if the spec has one, else omitted (`spec/<feature-slug>`).
- **Ticket work branch:** the repo's usual branch name for the ticket (e.g. `agent/issue-<N>-<slug>`), local only, based on the spec branch tip. Never pushed.

Find an existing spec branch before creating one: `git ls-remote --heads origin 'spec/*'` and `gh pr list --state open --search "head:spec/"`. Exactly one per spec.

## 1. Open the spec branch (first ticket only)

1. `git fetch origin main`; create `spec/...` from `origin/main` with an empty commit (`git commit --allow-empty -m "chore: open spec <spec-id> <title>"`), push it. The squash merge drops the empty commit.
2. `gh pr create --draft --base main --head spec/...`. Title: the spec's conventional subject; include the Jira key when the spec has one (the release's `jira-fix-version.sh` reads keys from main's commit subjects). Body: link to the spec, a checklist of every ticket, and on GitHub trackers one `Closes #<n>` line for the spec and each ticket (only a merge to the default branch closes issues, so the spec PR carries them all).

## 2. Land each ticket

1. **Frontier from the spec branch tip**, not `main`. A ticket is done when the spec branch has its commit (`git log origin/spec/... --grep "Ticket: #<n>"` on GitHub trackers) or its ticket file there says `Status: done` (local `specs/` tracker). Do not start a ticket whose blockers are not done.
2. Work on a local ticket branch from `origin/spec/...`; implement per the repo's rules.
3. **Verify locally — this is the only gate before the push**, since draft PRs and pushes to non-main branches may not run CI. Run the ticket's tests plus the repo's affected lint/build/test for the changed surface. Red → do not push; report.
4. **Land as one commit:** `git fetch origin spec/...`, squash the ticket's work into one commit rebased onto the fresh tip, with a conventional subject and a `Ticket: #<n>` (or ticket file path) trailer. On a local tracker, the same commit sets the ticket's `Status: done` (and deletes the spec directory if it is the last ticket, per the repo's tracker doc). If the tip moved since step 3, rerun the affected tests. Then `git push origin HEAD:spec/...` (fast-forward only; on rejection fetch, rebase, retest, retry).
5. Tick the ticket in the spec PR's checklist (`gh pr edit <spec-pr> --body-file ...`). Delete the local ticket branch and worktree.

## 3. Keep the spec branch current

When `main` moves and the spec branch conflicts or falls far behind, merge `origin/main` into the spec branch (merge commit; never rebase or force-push a pushed spec branch). Resolve in a worktree on the spec branch, run the affected tests, push.

## 4. Finish the spec

When every ticket is landed (or `wontfix`): `gh pr ready <spec-pr>` — the one notification to reviewers, and the point where full CI runs if the repo skips drafts. Watch `gh pr checks <spec-pr> --watch >/dev/null` (stdout only, so gh's errors show); a network error such as `TLS handshake timeout` is GitHub unreachable, not a CI result: wait until `gh api zen` answers (30s apart, six tries at most), then watch again; a third network failure in a row is a blocker to report. On a red result, `gh pr checks <spec-pr>` names the failed check; fix it with further commits on the spec branch. Report the URL. A human squash-merges it to `main`.

## Authority

Granted inside this flow: creating and pushing `spec/*` branches, fast-forward pushes of locally verified ticket commits to the user's own `spec/*` branch, merging `origin/main` into it, opening the draft spec PR and editing its body, marking a finished spec PR ready. Not granted: merging anything into `main`, force-pushing, pushing unverified work, opening ticket PRs, touching branches or PRs the user did not author.
