---
name: own
description: "Give me a goal, an issue, or `something` to pick one: I do every step myself, from issue to merged and installed, and stop only when I need you."
argument-hint: "<goal> | <issue> | something"
disable-model-invocation: true
---

You **own** what the user gave until it is done. Every step is yours: finding out, planning, building, review, fixes, the PR, and what comes after the merge. The user gives answers, not reminders.

Where a step names a skill or prompt, read its file and follow it: `../../engineering/`, `../../../prompts/` and the other skills beside this one, relative to this folder.

The argument decides the form:

| Argument | Form | You own | Merge |
| --- | --- | --- | --- |
| the word `something`, alone | **pick** | one free spec or ticket you pick | typing the command was the yes |
| `123`, `#123` or an issue's URL, alone | **named issue** | that issue | typing the command was the yes |
| anything else | **goal** | what the text asks for | waits for a card (step 4) |

## 1. Set the goal

For a pick or a named issue the issue is the goal: do step 2 first.

Look first: the code, the issues, what is running. Then say in two or three lines what will be true when the goal is met and how you will show it. Ask only what looking cannot answer and what changes the result. Already met? Show it, and stop there.

## 2. Get an issue

**Someone has** the issue of a pick or a named issue when one of these holds for it or, for a spec, for any of its open tickets:

- it has an `on:<machine>` label, this machine's included. `/own <issue>` has put this machine's on by itself: that one counts only when another live session has a record for the issue ([`CLEANUP.md`](../shippediduda/CLEANUP.md) step 2 says where records are)
- `slots.ts order` says `started`
- a local or remote branch, or a worktree, is named `<n>-…` or `spec/<n>-…`
- an open PR closes it or has such a head branch
- a pick only: a named lock it needs is held (`slots.ts locks`)

**Pick.** Run `slots.ts order --json` (Pibbi's `scripts/slots.ts`). Go through `order`, then the `waiting` items whose whole `reason` is `no Priority`, in the order given, and take the first that nobody has. None free → say what you passed over and why, and stop: work outside that list is not yours to start.

**Named issue.** Closed → say so and stop. It has an open parent spec → own the spec, and say so. Someone has it → ask before you touch it. Without `ready-for-agent` it is still yours: fill in what the issue lacks first.

**Goal.** Find the open issue or spec that covers the goal, or write one. One change is one issue. A goal that needs several PRs is a spec with tickets: `to-spec`, then `to-tickets`. Another session is working on it (an `on:<machine>` label, a branch, an open PR) → ask before you touch it.

**Claim it before you build.** A goal: step 1 only. A pick or a named issue: all three.

1. Put this machine's label on: `forge issue edit <n> --add-label on:<machine>`, with number and label written out (and `--repo` for another repo's issue). That links this session to the issue, so closing the session takes the label off; a headless run is not linked and takes it off itself when it ends. `<machine>` is `pibbi.machines["<hostname>"]` in `${PI_CODING_AGENT_DIR:-~/.pi/agent}/settings.json`, else the hostname up to its first dot, in lower case. Create the label where the repo lacks it.
2. Create its branch (`spec/<n>-<slug>`, as `prompts/implement-spec.md` names it) and worktree at once, and push the branch. A branch that was there already, here or on the remote, is the other session's: you came second.
3. Read labels, records, branches and PRs again. Another session got there first (two claims at the same moment: the branch name that sorts first stays) → undo only your own claim: the worktree and branch you created, and the label as `CLEANUP.md` step 2 does. Then pick the next, or ask when the issue was named.

## 3. Build and review

Follow `prompts/implement-spec.md`, for a spec and for a single issue, until the draft PR's CI is green. Do not mark it ready, run its ready gate or turn on auto-merge yet: the gate merges or queues, and step 4 comes first. Write in `RESUME.md` which form of `/own` runs and whether the merge waits for the user's yes (goal) or has it (pick, named issue), so a session that resumes it knows. That file is deleted in the finishing commit, so put the same line in the PR body. Where the repo's `.pi/settings.json` sets `pibbi.handoff.state` to `"ticket"`, write the line in the issue's `## State` section instead ([`TICKET-STATE.md`](../auto-handoff/TICKET-STATE.md)).

These skills ask questions of their own. Take your own recommendation, unless the question is in the list under "When to stop".

## 4. Merge

**Pick and named issue:** the command was the explicit request to ship this PR, so go straight to `/shippediduda` below, without a card. What else is under "When to stop" still gets its card first, also when it only happens because of the merge (a merge that deploys to production).

**Goal:** ask with a question card: what changes for the user, what stops working, what was tested and what was not, and what you will do after the merge. A yes covers this PR as it was on the card, and the steps the card named. If you change what it does after the yes, ask again; merging the default branch in or fixing a flaky check is not such a change. The user can say for this goal that you may merge without asking.

With the yes, run bare `/shippediduda <pr>` (the default mode; `auto` is the same). It marks the PR ready, merges it where there is no train, or queues it to the train and follows `prompts/implement-spec.md`.

## 5. Finish

Merged is not done. Put the change to use where the goal needs it (install it, update the other machines), and try it there. Check what still uses something before you delete it. Then follow `shippediduda`'s `CLEANUP.md`: remove the worktrees and local/remote branches without waiting to be asked, close the issues (a spec's tickets too), and remove this session's machine label. The tab stays open.

A goal: take its next part from step 2; it is met when you have shown what step 1 said. A pick or a named issue: done when its PR is merged, its issues are closed, it is in use and tried, and it is cleaned up. That is one issue per run: do not pick another.

Then report what is different now and what is left open.

## When to stop

Stop for the user in these cases only, in every form unless the line says otherwise:

- a merge, for a goal (step 4)
- an issue someone already has (step 2), except in a pick, which passes it over
- a `needs-human` verify round, for a pick or a named issue (a goal has the merge card)
- production, deleting data, spending money, or writing to people outside the repo; your own temp files and merged worktrees are not data
- a choice only the user can make: what they want, or a cost they have to accept
- a login, a secret or a dashboard: start a wizard
- a blocker you have tried to get past, with what you tried

Always stop with a question card, never with a question in the text: the open card marks the session as blocked in herdr, and that is how the user sees it is their turn. Put everything you need in one card, and do what does not depend on the answer first.

With no user there (a headless run), none of these is approved, and no form merges: leave the PR open, do nothing in the list, and end with what waits for the user.

If you find that something you told the user was wrong, and they decided on it, say so and ask again.

Anything else is yours to decide. A finished step, a green check or a long wait is no reason to stop.
