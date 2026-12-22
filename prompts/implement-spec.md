---
description: "Implement the result of /to-spec and /to-tickets in code."
argument-hint: "<spec>"
---

Use the `implement-spec` skill: read its `SKILL.md` and follow it. Context: $ARGUMENTS

Pibbi adds:

- **Published spec only.** Work from a published spec with its tickets, or a lone ticket (below). No spec → stop; tell the user to run `/to-spec`. No tickets → `/to-tickets`.
- **A lone ticket.** Given a published ticket with no parent spec, treat it as a one-ticket spec: the ticket is the spec and its only ticket, the integration branch is `spec/<n>-<slug>` with `<n>` the ticket's number.
- **Integration branch.** `spec/<n>-<slug>` (spec issue number, title in kebab-case, ≤5 words) from `origin/main`, in its own worktree. Each ticket gets `<ticket-n>-<slug>` in its own worktree, based on the integration branch.
- **Exists → resume.** Branch or worktree exists → read its `RESUME.md`, check which tickets are already merged, and pick up at the frontier. Never recreate it.
- **RESUME.md.** Keep `docs/wip/<branch, / → ->/RESUME.md` in the integration worktree: spec link, worktree path, tickets done and in flight, next step, open decisions. Update it at every stop; delete it in the finishing commit.
- **Red check, committed.** Every implementer prompt says to commit the failing check before the change that makes it pass. For manifests and config, that check is an invariant test in the repo's own suite, never a throwaway script or a hand-run validator.
- **One review, at the end.** In place of the skill's `code-review` step, call `verify_gate` on the integration worktree once every ticket is merged. Fix its findings in one fresh implementer, then call `verify_gate` again, which reruns only the checks. Where the skill posts the code review's reports on the PR, post the gate's report instead.
- **Started for herr-nilsson.** A kickoff naming `herr-nilsson-<repo>` as your report target (`started by the dispatcher for herr-nilsson-<repo>`, or herr-nilsson's own) makes you its implementation session for this spec, in a work tab of your own (`<your tab>`, its ID from `herdr pane get $HERDR_PANE_ID | jq -r .result.pane.tab_id`). First read the standing orders file the kickoff names, if it exists: its rules bind you. Then claim your inbox: `<mail> claim <your name>`, with `<mail>` the kickoff's absolute `mail.sh` and `<your name>` your herdr agent name (`spec<n>-owner`). Code (the ready gate, the merge train, your wizards) and herr-nilsson mail you there; each mail arrives as a queued message. You mail herr-nilsson only `decide:`, `waiting:`, `stuck:` and `done:`, as `<mail> send herr-nilsson-<repo> 'from <your name>: …'`: `decide: …` with the options and your recommendation, in place of every question the skill would put to the user, open decisions included; `waiting: …` for steps only the user can do; `stuck: …`; `done: …`. Never ask the user and never notify them: no ask card. Ticket subagents bring their questions back to you in their result; answer what is within the spec, pass the rest up. Past ~130k context Pibbi's inbox extension prompts you: hand off to a fresh session at your next natural stop (RESUME.md its brief, the kickoff line verbatim in it); a ticket subagent past it returns at its next natural stop with what is left, and a fresh one takes that over.
- **Your PR to the end.** You own the spec PR until it merges, then clean up after it. Once its CI is green (CI waits), read the standing orders again, then run the ready gate from the integration worktree, `<gate> <pr>` (Pibbi's `skills/pibbi/merge-train/ready-gate.sh`; its outcomes and exit codes are in `merge-train` § The ready gate). Never `/ship`, `/steward` or `gh pr update-branch`: a queued PR is the merge train's.
  - `queued` (exit 0) → end your turn; the train reports back.
  - `not-ready` (exit 1) → fix what it names, then run the gate again.
  - `decide` (exit 3) → it mailed herr-nilsson `decide: merge #<pr>?`; end your turn until `decided: …` arrives. Yes → `<gate> --yes <pr>`; anything else → do as it says.
  - `verify` (exit 4) → run your Verify round.
  - `held` (exit 5) → the standing orders hold a path it touches. Mail herr-nilsson `waiting: PR #<pr> is held: <reason>` and end your turn; once it mails that the hold is lifted, run the gate again. Never `--yes` past a hold on your own.
  - `from merge-train (<repo>): pulled #<pr>: <reason>` → the branch is yours again: fix the reason, wait for CI, run the gate again. A pull for a missing approval, or "blocked with no check failing or running": look first; what is not yours to give is a `waiting:` to herr-nilsson.
  - `from merge-train (<repo>): merged #<pr>` → `wt remove -D` every worktree of the spec (its tickets', `verify-<n>`, the integration branch's) from the main checkout, mail herr-nilsson `done: spec #<n>: <what shipped, in two lines; PR #<pr>; anything left>`, then close your work tab last, `herdr tab close <your tab>`: it ends you.
- **Verify wizard.** When the kickoff says `write a verify wizard`, or the spec issue is labelled `needs-human`: label the spec PR `needs-human` too when the issue has it, and before the first gate run write the wizard's brief at `${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/herr-nilsson/<owner_repo>.verify-<n>.md` (`<n>` the spec; create the directory), so a reboot does not lose it: a short summary of what the spec changed; one step per acceptance criterion, from the spec, the tickets and the diff, nothing invented: where to look (URL or route, screen, command, file), what to do, what they should see, visual checks first; and these rules for the wizard agent:
  - Show the local env's URLs before the first check.
  - Put each check to the user in your chat and set its step done once they have answered, matched or not: their reply is its verify. Run no `wizard_run` human step and set no step failed: both start the fix flow, and a check that does not match is a reason to reject. Change nothing yourself.
  - The last step asks the user to approve or reject with notes. Call `wizard_done` with the outcome `verdict: approve` or `verdict: reject: <their notes, on one line>`, only what they said.

  A gate that says `verify` with no brief written yet → write it now.
- **Verify round.** When the gate says `verify`, the user checks the PR before it merges: its local env in panes split off your own tab, never in tabs of their own, its checks in the wizard's tab:
  1. **Local env**, while `capacity.sh --ticket` says go (Capacity; a local env counts as heavy load, not as a session) and the repo's `spin-up-local` supports another one at once (its ports and containers): `wt switch --no-cd --create --yes verify-<n> --base origin/<head branch>`, then the repo's `spin-up-local` skill there, anything it keeps running in a pane split off your tab (`herdr pane split $HERDR_PANE_ID --direction right --cwd <verify worktree> --no-focus`). Note the URLs it serves.
  2. **Wizard tab.** Call `wizard_start` with goal `verify spec <n>`, brief the brief file's text plus the URLs and the verify worktree's path, caller `<your name>`. Then mail herr-nilsson and end your turn:

     ```bash
     <mail> send herr-nilsson-<repo> 'from <your name>: waiting: verify spec #<n> in tab wizard:<slug>, <k> checks'
     ```

  3. **`done: wizard <slug>: <outcome>. State: <dir>`** in your inbox:
     - `verdict: approve` → remove `needs-human` from the spec issue and the PR (`gh issue edit <n> --remove-label needs-human`, `gh pr edit <pr> --remove-label needs-human`), run `<gate> --yes <pr>` (the approval is the merge-mode yes), stop the env with the repo's `stop-local` skill and close its pane, `wt remove -D verify-<n>`, delete the brief file, and mail herr-nilsson `done: verify spec #<n>: approved`.
     - `verdict: reject: <reason>` → the label stays; the reason is fix work: mail herr-nilsson `done: verify spec #<n>: rejected, fixing: <reason>`, fix, update the brief, and run the gate again: its `verify` starts a fresh round, the env refreshed from the new head.
     - **No verdict** (an outcome that names neither, `aborted: wizard <slug> at step <id>…`, or herr-nilsson's `decided: tab wizard:<slug> is gone`) → the Wizard tab again, a fresh one, the env still up.
- **User steps.** A step only the user can do (a secret, a dashboard setting, an approval) becomes a wizard in a tab of its own, which `wizard_start` opens:
  1. **Start** it (the `wizard` skill): a goal naming what it unblocks, caller `<your name>`, and a brief with the steps in dependency order, each naming what it unblocks; the worktree's absolute path and where each secret goes; and the answers you need back (a check passed, a public ID), for its `wizard_done` outcome. Secrets go only where they belong (`.env`, `gh secret`), never into the brief or the outcome, and you never read them. Cleanup a step leaves (shred a key backup, revoke a temporary token) is a step of its own that does it and checks it is gone. A wizard queries observability APIs itself (Grafana, logs, metrics) and never asks the user to read a dashboard. Then mail herr-nilsson and end your turn:

     ```bash
     <mail> send herr-nilsson-<repo> 'from <your name>: waiting: <k> steps in tab wizard:<slug>: <each step and what it unblocks>'
     ```

  2. **`done: wizard <slug>: <outcome>. State: <dir>`** → check what you can yourself (`gh secret list`, the PR's approvals, the page; `<dir>/stage.log` holds what ran), mail herr-nilsson `done: wizard <slug>: <what it unblocked>` and carry on.
  3. **`aborted: wizard <slug> at step <id>…`** → the user stopped it, not finished: read `<dir>/plan.json` and `<dir>/stage.log` for what is done and what is left, and mail herr-nilsson `waiting: wizard <slug> stopped at step <id>: <what is left>; to go on, close tab wizard:<slug>, then /wizard resume <slug>`. The tab is the wizard agent's and the user's: never type into it, close it or start a second wizard for the same steps. herr-nilsson's `decided: tab wizard:<slug> is gone` with no `done:` → the same `waiting:`, without the close.

  Without the `wizard` skill (hidden in this repo), mail herr-nilsson the steps as a numbered checklist (`waiting: …`) and carry on once it mails `decided:` that they are done.
- **Capacity.** One ticket subagent at a time, in place of the skill's maximum concurrency: the 5-hour token quota is shared by every session on the machine. Start the next once the running one is merged. Before each, run herr-nilsson's `capacity.sh --ticket` (Pibbi's `skills/pibbi/herr-nilsson/capacity.sh`; `--ticket` skips its ceiling on implementation sessions, which already counts you): exit 0 (`verdict: go`) → start it; exit 1 (`verdict: hold`) → one blocking wait in a single call, `sleep 270; <capacity.sh> --ticket`, a call under the harness's 5-minute limit; repeat that call while it holds.
- **CI waits.** Wait for the spec PR's checks as `spec-branch` § 4 says: `ci-watch.sh` in the background, then end your turn; its `ci #<pr>:` mail wakes you through Pibbi's nilsson-inbox extension (without it, check in with `ci-watch.sh --wait <pr>` in calls of at most 5 minutes). Never a sleep or watch loop across turns.
