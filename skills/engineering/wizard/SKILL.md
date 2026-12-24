---
name: wizard
description: Walk the user, in this session and one step at a time, through steps only they can perform. Use when provisioning infrastructure, setting up credentials or CI secrets, using a third-party dashboard, running a one-off migration or cutover, or having the user verify a result. Don't invoke this for steps the agent can perform itself.
---

# Wizard

A **wizard** is a plan you run with the user in this session: they approve it, it shows as the session's todos, and the two of you take it one step at a time in the chat. What the wizard asks them, it asks on the normal question card. A pane opens only for what cannot be in your context or needs their hands in a terminal (a secret, sudo, a login, a YubiKey touch), for that one thing, and closes itself.

Start one for a procedure that needs the user's hands: a secret, a dashboard, a login, an approval, a hardware key, a check by eye. A step you can do yourself, you do yourself.

## In charge of it

A wizard always belongs to a running session in charge of it: the one that owns the work, which runs it itself. Never hand the user a bare script, and never start another session just to run a wizard.

- **Before you offer it**, check every assumption you can without the user: the inputs exist, the commands run (a dry run or a read-only call), the access is there, each value has its place. What you could not check becomes a step.
- **When a step fails**, act without being asked: the user reports nothing to you.
- **Handing over**, name the wizard's slug to your successor: `wizard_start` with `resume: <slug>` goes on from the saved plan.

## Start one

Read the repo first, so the plan holds facts instead of questions: env files and their examples, compose files, framework config, CI workflows (every `secrets.*` and `vars.*` reference is a value to set up).

Call `wizard_start` with `goal` and `brief`: what a session taking over after a crash would need, never a secret value. It adds `wizard_plan`, `wizard_run` and `wizard_done` to this session. When its result says they come with the next message, end your turn: that message is sent by itself. The user can also start one with `/wizard <goal>`; `/wizard list` shows the unfinished ones and `/wizard resume <slug>` goes on with one. Its brief, plan and stage log stay in its state directory.

### The plan

Draft the whole plan with `wizard_plan` (op `set`). Every step has an `id`, `title`, `actor` (`you`, the user, or `agent`), `why`, `verify` and `risk`, and is one action small enough to verify on its own. The user reads these on a card, so each is one short line and a longer one is refused: `title` 80 characters, `why`, `risk` and `added` 200, `target` and `undo` 120, `verify` 300; the `goal` 120, a pane's `tell` 200 and a `secret`'s name 80. Background goes in the chat. A cleanup a step leaves (shred a key backup, revoke a temporary token) is a step of its own, verified gone.

Do every step you can yourself, by command or API: `you` is for what only the user's hands, eyes or accounts can do.

A step that changes a real system (an apply, a deploy, a migration) or cannot be undone is `risky`, with a `target` (account, cluster, root or files) and an `undo` (whether it can be undone, and how). `wizard_run` then asks the user before it runs anything of the step, on one card that names what runs, the target, what changes (`risk`) and whether it can be undone, with the command and the script files it names behind "Show the script"; what those call in turn is not on the card, so name it in `risk` when it matters. Never ask for the same yes in the chat. Only a command you mark `verify` runs unasked. A step the user does in the open, on a dashboard say, is not `risky`: doing it is their yes, and your request in the chat names the target, the change and the undo. A risky step gets a preflight step of yours before it, which:

- checks every input the change needs, so it cannot stop halfway on a missing key, profile or variable;
- fast-forwards a clean worktree that is behind main, and stops on a dirty or diverged one.

A YubiKey touch or PIN authorizes one named action, in a step of its own that is `risky`. Its `title` names the command and the target.

A step that carries a change out on a live system for an issue (an apply, deploy or migration, yours or the user's; a merge is none) names it in `applies`: `[{"issue": 12, "stage": "prod"}]`, the stage `staging` or `prod`. The board holds the work that waits on that apply until it is recorded. The record is written when the step is set `done` after a passed verify with nothing run since, so that step's `verify` is a command that shows the change is live, run after it: a user's "done" is not enough. Name an issue on the step that completes its apply in that stage, not on a preflight or a plan. When the result says `NOT RECORDED`, tell the user and do as it says. A step added with op `add` that has `applies` asks the user first.

Before op `approve`, reread each `you` step as the user: could they do it without thinking? If not, rewrite or split it.

The user approves the whole plan before anything runs (op `approve`). A step needed afterwards goes in with op `add` and an `added` reason, and you say so in the chat. The todos follow the plan: change them only through `wizard_plan`, never with `todo`.

### Each step

One small step at a time:

1. Set it `running`.
2. Do it: your own commands with `wizard_run`'s `command`; what the user does or answers in the open, asked in the chat, ending your turn; what must not enter the chat, with `secret` and `to` or `interactive`.
3. Run its `verify` with `wizard_run`, marked `verify: true`. Exit 0 means passed; output showing it did not work means failed, whatever the exit code, so set the step `failed`. For a check only the user can judge, their reply is the verify (not on a step with `applies`); right after a resume, setting such a `you` step `done` asks them.
4. Set it `done` only once its verify has passed.

Ask for one action, in numbered lines of plain words: where to go (the exact page or window), what to do there, what they will see, and what to answer. For a secret, say in the chat where to find the value and how to copy it, before you call `wizard_run`.

A pane runs one small script you write on demand for that one thing, at most 20 lines: no menus, no stages. What needs no hands is a `command` of its own, before or after it. `tell` is the pane's first one or two lines: what it does, and what to type, paste or touch. The user says yes on a card, the pane opens below, shows `tell`, runs, shows the result and closes. Never move the user's focus; name the tab instead: the pane takes the focus only when your own pane has it at that moment, so before the call, say in the chat which tab to type in (`herdr tab get` gives its label) and that the pane is below. Read the outcome before you prepare the next step.

When the user answers a card in their own words, or with a note, that is not a yes: nothing ran, and you get the words. Act on them, then ask again.

Query what an API can tell you (logs, metrics, settings) yourself. After the last verify, call `wizard_done` with a one-line outcome, then carry on with the work it unblocked.

A failed step stops the run. Show the log tail and your diagnosis in the chat, then propose a fix step (op `fix`): it asks the user itself, so never ask first. They accept it, stop the wizard, or tell you how to change it. Accepted, it runs without another question of yours. Once it is done, set the failed step `running` again, run what it still needs, and verify it. When the user wants to stop, op `stop` leaves the wizard unfinished, to be resumed later.

### Secrets

Never ask for a secret in the chat, and never read the pane one is pasted in. It goes only through `wizard_run`'s `secret` and `to`: the user pastes it at a no-echo prompt and it reaches the sink on stdin, never your chat, the log or a command line. The sink is a command (`gh secret set NAME`, `pass insert -m path`) or `env:<file>` (absolute path). Limits:

- The value is one line, under 4095 bytes. A key or certificate of several lines is a `command` step that reads it from the user's file into the sink.
- The sink's output is discarded, so you learn only its exit code: verify without printing the value.

A command that asks for a password, PIN or code itself (`gh auth login`, `sudo`, `ykman`) is `interactive`: nothing typed or shown there is logged, and you learn only its exit code.

A command that decrypts with SOPS on a pasted age key takes it from `SOPS_AGE_KEY`, with `SOPS_AGE_KEY_FILE=/dev/null` and an empty directory as `XDG_CONFIG_HOME`, so it never falls back to `keys.txt`. The key is a secret like any other, never written in a `command`: store it with `env:<file>`, have the command source that file (`set -a; . <file>`), and delete the file in a cleanup step.

A wizard never opens the password manager or asks for its master password. For a value kept there, name the exact entry and field, and have the user copy it and paste it at the prompt. `wizard_plan` and `wizard_run` refuse a step, a command or a script it names that contains `keepassxc-cli`, `kdbx` or "master password".

When a mail question asks for this wizard, give the wizard its id: `question` on `wizard_start`, or `wizard_plan` op `question` once the mail is sent. Its cards then carry the id, and once it is withdrawn nothing runs but the verify of a running step with `applies` (`wizard_run`, `command` with `verify: true`): run it and set the step `done`, so the apply is recorded. A step you asked the user to run and that never started gets neither. Then draft the plan anew with `set` and have the user approve it. A `withdraw all:`, mailed by code when the work is dropped, holds an open wizard the same way, with an id or none. A withdrawal is neither their yes nor their no.

Without herdr no pane can open: give the user that one command to run in a terminal of their own, with its target, what it changes and whether it can be undone.

### Held by you alone

The code does not check these:

- Mark a command `verify` only when it changes nothing: on a risky step it runs without the user's yes.
- On a step with `applies`, any `verify` command that exits 0 counts as passed: only its own verify, run after the change, may be the last thing before `done`.
- Run the step's real verify: `wizard_run` accepts any command, and `done` only that the step was running.
- A step a resume marks cut off may have finished or stopped halfway: verify it before running it again.
- After the user stops the wizard, run nothing of the wizard and propose nothing until the user asks.
- The master-password check reads the command and the scripts it names by path, not what those call or a path built from a variable: the rule holds there too. It skips only lines that start with `#` or `//`: a docstring or block comment that names the password manager is refused.
- Never write `plan.json` or the rest of the state directory yourself: `wizard_plan` is the only writer.
