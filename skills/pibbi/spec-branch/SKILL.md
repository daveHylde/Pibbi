---
name: spec-branch
description: "Deliver a spec as one squash-merged PR, tickets committed to its integration branch. Use for spec tickets or branches."
argument-hint: "[spec or ticket ref]"
---

One spec, **one PR, one notification, one deploy**. Each ticket lands as one commit pushed straight onto the spec's integration branch. No ticket PRs.

This is the user's personal flow, not a repo rule: only the user's own specs, never someone else's spec branch, never repo docs requiring it. A ticket with no parent spec gets its own PR to `main`.

## Names

- **Spec branch:** `spec/<spec-id>-<slug>`. `<spec-id>` is the parent issue number, else the tracker key (`ABC-123`), else dropped (`spec/<slug>`).
- **Ticket branch:** the repo's usual name for the ticket, based on the spec branch tip. Local only, never pushed.

One spec branch per spec: look first with `git ls-remote --heads origin 'spec/*'` and `forge pr list --state open --search "head:spec/"`.

## 1. Open the spec branch (first ticket only)

1. `git fetch origin main`; from `origin/main`, create `spec/...` with `git commit --allow-empty -m "chore: open spec <spec-id> <title>"` and push. The squash drops the empty commit.
2. `forge pr create --draft --base main --head spec/...`. Title: the spec's conventional subject, with its Jira key if it has one (`jira-fix-version.sh` reads keys off main). Body: the spec link, a checklist of every ticket, and on GitHub or Gitea one `Closes #<n>` per spec and ticket: only the merge to `main` closes issues.

## 2. Land each ticket

1. **Frontier from the spec branch tip**, not `main`. A ticket is done when the spec branch has its commit (`git log origin/spec/... --grep "Ticket: #<n>"`) or its ticket file says `Status: done`. Blocked tickets wait.
2. Work on a local ticket branch from `origin/spec/...`.
3. **Verify locally. Before the push this is a ticket's only gate**: drafts and non-main pushes may run no CI. Ticket tests plus the repo's targeted check (`pibbi.verifyGate.targetedCheck` in `.pi/settings.json`, the changed code files as its arguments; none named → affected lint, build and test). The full check waits for § 4. Red → don't push; report. Where the spec PR does run CI, look at the last push's checks (`forge pr checks <spec-pr>`) before landing the next ticket: red → fix it first, a local pass does not overrule it (red only because `docs/wip/` still holds the resume note is expected until the finishing commit, not red); still running → carry on and look at the next stop; none → `forge pr view <spec-pr> --json mergeable`; `CONFLICTING` stops CI from starting → § 3; otherwise look again at the next stop. A resume or handoff note records the CI state with its commit beside the local check's result.
4. **Land as one commit** on the fresh `origin/spec/...` tip: conventional subject, `Ticket: #<n>` trailer (or the ticket file path). On a local tracker the same commit sets `Status: done`, and on the last ticket deletes the spec directory as the tracker doc says. Tip moved since step 3 → rerun the affected tests. `git push origin HEAD:spec/...`, fast-forward only; rejected → fetch, rebase, retest, retry.
5. Tick the ticket in the spec PR body. Delete the ticket branch and worktree.

## 3. Keep the spec branch current

`main` moved and the spec branch conflicts or lags far behind → merge `origin/main` in, in a worktree, run the affected tests, push. Never rebase or force-push a pushed spec branch.

## 4. Finish the spec

Every ticket landed or `wontfix` → on the spec branch, in a worktree, merge `origin/main` in, then call `verify_gate` until it says go ahead, fixing its findings with more commits (no such tool: `shippediduda` step 4's order). The full check runs once, here, where the repo names a targeted one (or is taken from CI, where `pibbi.verifyGate.ciChecks` names it and it passed on that commit). Update the existing draft PR only with the state it passed; if `main` moves after that, merge again only on a conflict or when it touched the spec's files, then call the gate again. Without an explicit request from David to ship, report the draft URL and stop here. With one, run bare `/shippediduda <spec-pr>` and follow its steps 7–12; the CI waits below are its step 8.1, its step 9 marks the PR ready and chooses direct merge or train, and its step 10 merges directly or runs the ready gate. Ready is the one notification, and where full CI runs. Wait for CI in one background job, never sleep or watch rounds across turns: `setsid nohup <skill dir>/../shippediduda/ci-watch.sh <spec-pr> >/dev/null 2>&1 &`; then check in with `ci-watch.sh --wait <spec-pr>` in calls of at most 5 minutes, as `shippediduda` 8.1 says. An `unknown` is not a CI result. One whose error is a network error such as `TLS handshake timeout` is GitHub unreachable: wait until `forge api zen` answers (30s apart, six tries), then start the watch again; a third network failure in a row is a blocker. Any other `unknown` → `shippediduda`'s `FAILURES.md` § CI. Red → `forge pr checks <spec-pr>` names the check; fix it with more commits, each through the gate (it picks the check) before its push. Its report names the URL, the merge or queued train, and the cleanup: `/shippediduda` merges where no train runs, otherwise the train lands it, and `CLEANUP.md` follows the merge. The tab stays open.

## Authority

**Granted:** creating and pushing `spec/*` branches, fast-forward pushes of verified ticket commits to the user's own `spec/*`, merging `origin/main` into it, opening the draft PR and editing its body; marking it ready and merging or queueing it only when David explicitly asked to ship.

**Not granted:** marking it ready or merging into `main` without that request, force-pushing, pushing unverified work, ticket PRs, touching branches or PRs the user did not author.
