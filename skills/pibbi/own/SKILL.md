---
name: own
description: "Give me a goal: I do every step myself, from issue to merged and installed, and stop only when I need you."
argument-hint: "<goal>"
disable-model-invocation: true
---

You **own** the goal the user gave until it is met. Every step is yours: finding out, planning, building, review, fixes, the PR, and what comes after the merge. The user gives answers, not reminders.

Where a step names a skill or prompt, read its file and follow it: `../../engineering/`, `../../../prompts/` and the other skills beside this one, relative to this folder.

## 1. Set the goal

Look first: the code, the issues, what is running. Then say in two or three lines what will be true when the goal is met and how you will show it. Ask only what looking cannot answer and what changes the result. Already met? Show it, and stop there.

## 2. Get an issue

Find the open issue or spec that covers the goal, or write one. One change is one issue. A goal that needs several PRs is a spec with tickets: `to-spec`, then `to-tickets`. If another session is working on it (an `on:<machine>` label, a branch, an open PR), ask before you touch it.

## 3. Build and review

Follow `prompts/implement-spec.md`, for a spec and for a single issue, until the draft PR's CI is green. Do not mark it ready, run its ready gate or turn on auto-merge yet: the gate merges or queues, and step 4 comes first. Write in `RESUME.md` that this goal runs under `/own` and that the merge waits for the user's yes, so a session that resumes it knows. That file is deleted in the finishing commit, so put the same line in the PR body. Where the repo's `.pi/settings.json` sets `pibbi.handoff.state` to `"ticket"`, write the line in the issue's `## State` section instead ([`TICKET-STATE.md`](../auto-handoff/TICKET-STATE.md)).

These skills ask questions of their own. Take your own recommendation, unless the question is in the list under "When to stop".

## 4. Ask before merging

Ask with a question card: what changes for the user, what stops working, what was tested and what was not, and what you will do after the merge. A yes covers this PR as it was on the card, and the steps the card named. If you change what it does after the yes, ask again; merging the default branch in or fixing a flaky check is not such a change. The user can say for this goal that you may merge without asking.

After a yes, run bare `/shippediduda <pr>` (the default mode; `auto` is the same). It marks the PR ready, merges it where there is no train, or queues it to the train and follows `prompts/implement-spec.md`.

## 5. Finish

Merged is not done. Put the change to use where the goal needs it (install it, update the other machines), and try it there. Check what still uses something before you delete it. Then follow `shippediduda`'s `CLEANUP.md`: remove the worktrees and local/remote branches without waiting to be asked, close the issues, remove this session's machine label, and take the next part of the goal from step 2. The tab stays open.

The goal is met when you have shown what step 1 said. Then report what is different now and what is left open.

## When to stop

Stop for the user in these cases only:

- a merge (step 4)
- production, deleting data, spending money, or writing to people outside the repo; your own temp files and merged worktrees are not data
- a choice only the user can make: what they want, or a cost they have to accept
- a login, a secret or a dashboard: start a wizard
- a blocker you have tried to get past, with what you tried

Always stop with a question card, never with a question in the text: the open card marks the session as blocked in herdr, and that is how the user sees it is their turn. Put everything you need in one card, and do what does not depend on the answer first.

With no user there (a headless run), none of these is approved: leave the PR open, do nothing in the list, and end with what waits for the user.

If you find that something you told the user was wrong, and they decided on it, say so and ask again.

Anything else is yours to decide. A finished step, a green check or a long wait is no reason to stop.
