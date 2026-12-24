---
name: wizard
description: Walk the user, in this session and one step at a time, through steps only they can perform. Use when provisioning infrastructure, setting up credentials or CI secrets, using a third-party dashboard, running a one-off migration or cutover, or having the user verify a result. Don't invoke this for steps the agent can perform itself.
---

# Wizard

A **wizard** is a plan you run by yourself in this session, asking the user only for what only they can do or should sign off. It starts when you draft it, shows as the session's todos and goes one step at a time; you own the plan, the checks, the fixes and any undo. What the wizard asks them, it asks on the normal question card. A pane opens only for what cannot be in your context or needs their hands in a terminal (a secret, sudo, a login, a YubiKey touch), for that one thing, and closes itself.

Start one for a procedure that needs the user's hands: a secret, a dashboard, a login, an approval, a hardware key, a check by eye. A step you can do yourself, you do yourself.

## In charge of it

A wizard always belongs to a running session in charge of it: the one that owns the work, which runs it itself. Never hand the user a bare script, and never start another session just to run a wizard.

- **Before you offer it**, check every assumption you can without the user: the inputs exist, the commands run (a dry run or a read-only call), the access is there, each value has its place. What you could not check becomes a step.
- **When a step fails**, act without being asked: the user reports nothing to you.
- **Handing over**, name the wizard's slug to your successor: `wizard_start` with `resume: <slug>` goes on from the saved plan.

## Start one

Read the repo first, so the plan holds facts instead of questions: env files and their examples, compose files, framework config, CI workflows (every `secrets.*` and `vars.*` reference is a value to set up). Look for a script there before you write one; a second one-off wizard of the same kind means the shared part becomes a script in the repo, with tests.

Call `wizard_start` with `goal` and `brief`: what a session taking over after a crash would need, never a secret value. It adds `wizard_plan`, `wizard_run` and `wizard_done` to this session. When its result says they come with the next message, end your turn: that message is sent by itself. The user can also start one with `/wizard <goal>`; `/wizard list` shows the unfinished ones and `/wizard resume <slug>` goes on with one. Its brief, plan and stage log stay in its state directory.

### The plan

Draft the whole plan with `wizard_plan` (op `set`). Every step has an `id`, `title`, `actor` (`you`, the user, or `agent`) and `verify`, and is one action small enough to verify on its own. A cleanup a step leaves (shred a key backup, revoke a temporary token) is a step of its own, verified gone.

### The card

Every card of a step has one shape, made from these fields:

- `intro`: what and why, at most three sentences. Required on a step of the user's and on a sign-off; give it to every step that opens a pane.
- `clicks`: what the user does, one to four lines, unnumbered. Required on a step of the user's.
- `url`: optional, on a step of the user's: the http or https page they act on.

A sign-off's card adds a line the code writes, `This changes production: <target>.` or `This cannot be undone.`, and both for an `irreversible` step that applies to `prod`; a sign-off and a touch show the exact command, or offer "Show the script" when it does not fit. No card shows `verify` or `undo`. The options are `Go` and `Later`: A Go with a note, own words or a closed card runs and opens nothing, and `Later` stops the wizard, to be resumed.

A longer field is refused: `title` 80 characters, `intro` 240 in at most three sentences, each of at most four `clicks` 80, `added` and `reason` 200, `target` and `undo` 120, `verify` 300; the `goal` 120, a pane's `tell` 200 and a `secret`'s name 80. Background goes in the chat.

Do every step you can yourself, by command or API: `you` is for what only the user's hands, eyes or accounts can do.

**Count the user's actions before you draft, and cut them.** Put the secrets and the hardware-key touches that only unlock or read in one pane, early; a touch that approves a change stays with that change. One yes covers one decision: apply, commit and PR of the same reviewed change are one; going live and deleting the old credential are separate. Your own checks are not steps: they belong to the step they prove.

A step that changes production or cannot be undone needs a **sign-off**: `signoff` (`production` or `irreversible`), with a `target` (account, cluster, root or files) and an `undo` (whether it can be undone, and how). Reading, unlocking and an undoable change outside production need none. An `agent` step that applies to `prod` without one is refused. `wizard_run` then asks the user right before each run of the step, on one card with the command; "Show the script" holds it and the script files it names when they do not fit. What those call in turn is not on the card, so name it in `intro` when it matters. Never ask for the same yes in the chat; a touch on a shown change is that yes. Only a command you mark `verify` runs unasked. A step the user does in the open, on a dashboard say, needs no `signoff`: doing it is their yes, and its `intro` names the target and the change. A step whose `applies` names `prod` counts as one with a sign-off, whoever its actor is: its cards carry the production line, and `wizard_run` asks before each run of it but a `verify`. Before the change of a step with a sign-off, in that step:

- check every input the change needs, so it cannot stop halfway on a missing key, profile or variable;
- fast-forward a clean worktree that is behind main (that command changes files, so it is no `verify`), and stop on a dirty or diverged one.

A YubiKey touch or PIN authorizes one named action: the step's `title` names the command and the target.

A touch on a change you showed the user is their yes to applying it: touch and apply are one `interactive` run of the step that makes the change, behind one card, and no later step, card or chat question asks for that yes again. Before the run, show the change in the chat (the plan output, the diff) and save it where the script can read it. The script compares what it would apply with that and applies only what you showed, a saved plan file say. If it differs, it applies nothing, writes the difference, free of secrets, to a file and exits non-zero: read it, name the difference in the chat and show the new change; the changed one goes in a fix step, whose own `intro` names the difference, so its card carries it and is a new sign-off. The step that failed then needs only its verify, not another apply; a step that has run is never edited. The verify and `applies` stay as for any change. The yes is for that one run: another target or a later production change asks anew. A touch that only unlocks or reads, before a change was shown, is no yes to a change.

A step that carries a change out on a live system for an issue (an apply, deploy or migration, yours or the user's; a merge is none) names it in `applies`: `[{"issue": 12, "stage": "prod"}]`, the stage `staging` or `prod`. The board holds the work that waits on that apply until it is recorded. The record is written when the step is set `done` after a passed verify with nothing run since, so that step's `verify` is a command that shows the change is live, run after it: a user's "done" is not enough. Name an issue on the step that completes its apply in that stage, not on a preflight or a plan. When the result says `NOT RECORDED`, tell the user and do as it says.

Before op `set`, reread each `you` step as the user: could they do it without thinking? If not, rewrite or split it.

Op `set` starts the wizard: put no plan before the user. A step needed afterwards goes in with op `add` and an `added` reason, one no longer needed is `skipped` with a `reason`, and you say so in the chat; once something has run, `set` replaces the plan no more. The todos follow the plan: change them only through `wizard_plan`, never with `todo`.

### Each step

One small step at a time:

1. Set it `running`.
2. Do it: your own commands with `wizard_run`'s `command`; what the user does in the open, with `wizard_run` with only the step's id; what must not enter the chat, with `secret` and `to` or `interactive`. A question that needs their words, ask in the chat and end your turn.
3. Run its `verify` with `wizard_run`, marked `verify: true`. Where a command can prove the result, the user's Done is no proof: run it, and a step with `applies` cannot be set `done` without it. Exit 0 means passed; a `verify` that exits non-zero marks nothing: correct the check, or set the step `failed`. Output showing it did not work means failed, whatever the exit code, so set the step `failed`. For a check only the user can judge, their reply is the verify (not on a step with `applies`); right after a resume, setting such a `you` step `done` asks them.
4. Set it `done` only once its verify has passed.

Ask for one action, in `clicks` of plain words: where to go (the exact page or window), what to do there and what they will see. For a secret, the `clicks` say where to find the value and how to copy it.

With a `url`, the card asks Go first, which opens the page in their default browser; then comes Done / It is not there / Later. Without one, that second card is the only one. A page that does not open is said on the card, with its link.

A pane runs one small script you write on demand for that one thing, at most 20 lines: no menus, no stages. What needs no hands is a `command` of its own, before or after it, but the compare and apply a touch approves, which run in its script. `tell` is the pane's first one or two lines: what it does, and what to type, paste or touch. One Go covers one pane, which may take several secrets for one purpose (`more`), each to its own sink. After the Go the pane opens below, shows `tell`, runs, shows the result and closes. Never move the user's focus; name the tab instead: the pane takes the focus only when your own pane has it at that moment, so before the call, say in the chat which tab to type in (`herdr tab get` gives its label) and that the pane is below. Read the outcome before you prepare the next step.

Words on a card, a note or your own reading of a closed card are no Go: you get the words, act on them, then ask again.

Query what an API can tell you (logs, metrics, settings) yourself. After the last verify, call `wizard_done` with a one-line outcome, then carry on with the work it unblocked.

A failed step stops the run. Show the log tail and your diagnosis in the chat, then add a fix step (op `fix`) and run it: it needs no yes, unless it is itself something only the user can do or sign off. The third failed fix of one step stops the wizard: tell the user in the chat, with your diagnosis. Once a fix is done, set the failed step `running` again, run what it still needs, and verify it. When the user wants to stop, op `stop` leaves the wizard unfinished, to be resumed later.

### The hidden browser

For what a site offers only in a browser, take an API or a command first, then the wizard's hidden browser, then the user. Only a step that needs their login gets one: in that step, `wizard_run` with `signin`: `url`, one sign to wait for (`text`, which only a signed-in page has, or `address`, what such a page's address starts with; give `text` where you can, as it is surer: an `address` is checked headless only by where the page stands after a moment, with no visible password field) and the `clicks` that do the work by hand. On their Go a window opens with a browser profile of this wizard's own, closes once the sign is seen, and the browser goes on headless. A seen sign is no proof of a sign-in, so first look narrowly with a `verify: true` command (`agent-browser get title` or a true/false `eval`; no snapshot yet), which is not the step's own verify, and if they are not in, call `signin` again with a `text` only a signed-in page has. An `address` that `url` itself starts with is refused, and one the page already has as the window opens (a redirect to the login page) proves no sign-in: the window closes with nothing handed to the user, so call again with a `text` sign or a narrower `address`. Then drive it with `wizard_run` commands that call `agent-browser` with no session, profile or headed option, so sign-off, log and refusals apply to them as to any command; a change there needs a `signoff` like any other. The profile is deleted when the wizard is done or stopped, or its session ends: a resumed wizard signs in again.

Where the hidden browser is of no use (no `agent-browser`, the window closed, no sign in time, the site refuses it, or the sign-in is lost headless), the user gets the step as a card with your `url` and `clicks`. A site that refuses it only later is the same: show that card with a `you` step added for it.

A page that shows a new secret never reaches your context: no snapshot, screenshot or printed text of it. One `command` takes the value straight to its sink (`agent-browser get value <selector> | gh secret set NAME >/dev/null 2>&1`). If that cannot be done, the user copies it and pastes it in a pane (`secret` and `to`).

### Secrets

Never ask for a secret in the chat, and never read the pane one is pasted in. It goes only through `wizard_run`'s `secret` and `to`: the user pastes it at a no-echo prompt and it reaches the sink on stdin, never your chat, the log or a command line. The sink is a command (`gh secret set NAME`, `pass insert -m path`) or `env:<file>` (absolute path). Limits:

- The value is one line, under 4095 bytes. A key or certificate of several lines is a `command` step that reads it from the user's file into the sink.
- The sink's output is discarded, so you learn only its exit code: verify without printing the value.

A command that asks for a password, PIN or code itself (`gh auth login`, `sudo`, `ykman`) is `interactive`: nothing typed or shown there is logged, and you learn only its exit code.

A command that decrypts with SOPS on a pasted age key takes it from `SOPS_AGE_KEY`, with `SOPS_AGE_KEY_FILE=/dev/null` and an empty directory as `XDG_CONFIG_HOME`, so it never falls back to `keys.txt`. The key is a secret like any other, never written in a `command`: store it with `env:<file>`, have the command source that file (`set -a; . <file>`), and delete the file in a cleanup step.

A wizard never opens the password manager or asks for its master password. For a value kept there, name the exact entry and field, and have the user copy it and paste it at the prompt. `wizard_plan` and `wizard_run` refuse a step, a command or a script it names that contains `keepassxc-cli`, `kdbx` or "master password".

When a mail question asks for this wizard, give the wizard its id: `question` on `wizard_start`, or `wizard_plan` op `question` once the mail is sent. Its cards then carry the id, and once it is withdrawn nothing runs but the verify of a running step with `applies` (`wizard_run`, `command` with `verify: true`): run it and set the step `done`, so the apply is recorded. A step you asked the user to run and that never started gets neither. Then draft the plan anew with `set`, and either have the user approve it (op `approve`) or, when a new request asks for it, give the wizard that id (op `question`). A `withdraw all:`, mailed by code when the work is dropped, holds an open wizard the same way, with an id or none. A withdrawal is neither their yes nor their no.

Without herdr no pane can open: give the user that one command to run in a terminal of their own, with its target, what it changes and whether it can be undone.

### Held by you alone

The code does not check these:

- Whether a step touches production or cannot be undone is not something the code can see: give every one that does a `signoff`.
- That a touch's script applies only the change shown is yours to write: the card and the touch cover whatever it runs.
- Mark a command `verify` only when it changes nothing: on a step with a sign-off, or one that applies to prod, it runs without the user's yes.
- On a step with `applies`, any `verify` command that exits 0 counts as passed: only its own verify, run after the change, may be the last thing before `done`.
- Run the step's real verify: `wizard_run` accepts any command, and `done` only that the step was running.
- A step a resume marks cut off may have finished or stopped halfway: verify it before running it again.
- After the user stops the wizard, run nothing of the wizard and propose nothing until the user asks.
- The master-password check reads the command and the scripts it names by path, not what those call or a path built from a variable: the rule holds there too. It skips only lines that start with `#` or `//`: a docstring or block comment that names the password manager is refused.
- Never write `plan.json` or the rest of the state directory yourself: `wizard_plan` is the only writer.
