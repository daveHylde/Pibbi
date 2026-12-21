---
name: wizard
description: Start a wizard tab, where an agent walks the user through steps only they can perform. Use when provisioning infrastructure, setting up credentials or CI secrets, using a third-party dashboard, running a one-off migration or cutover, or having the user verify a result. Don't invoke this for steps the agent can perform itself.
---

# Wizard

A **wizard** is a herdr tab, `wizard:<slug>`, with an agent in wizard mode on the left, the plan view at top right and the I/O shell, where every step runs, at bottom right. The wizard agent plans the steps, the user approves them, and the two take them one by one. Its brief, plan and stage log stay in its state directory, which every report names.

Start one for a procedure that needs the user's hands: a secret, a dashboard, a login, an approval, a hardware key, a check by eye. A step you can do yourself, you do yourself.

## Start one

Read the repo first, so the brief holds facts instead of questions: env files and their examples, compose files, framework config, CI workflows (every `secrets.*` and `vars.*` reference is a value to set up).

Call `wizard_start` with `goal`, `brief` and `caller`, your herdr agent name. The wizard agent knows only the brief: the steps in dependency order with what each unblocks, absolute paths, where each value goes, and what you need back. Secret values never go in it. The user can also start one with `/wizard <goal>`; `/wizard list` shows the unfinished ones.

It mails `caller` when it is over:

- `done: wizard <slug>: <outcome>. State: <dir>`: check what you can yourself; `<dir>/stage.log` holds what ran.
- `aborted: wizard <slug> at step <id>…`: the user stopped it, not finished. `<dir>/plan.json` and the stage log show what is left. The tab stays open; once the user has closed it, their `/wizard resume <slug>` goes on from the saved plan.

The tab is the wizard agent's and the user's: it alone closes it. Without herdr, `wizard_start` fails: give the user a numbered checklist instead.

## In the wizard tab

The rest is the wizard agent's.

### The plan

Draft the whole plan with `wizard_plan` (op `set`) from the brief. Every step has an `id`, `title`, `actor` (`you` or `agent`), `why`, `verify` and `risk`, and is one action small enough to verify on its own. A cleanup a step leaves (shred a key backup, revoke a temporary token) is a step of its own, verified gone.

The user approves the whole plan before anything runs (op `approve`). A step needed afterwards goes in with op `add` and an `added` reason, which the plan view shows.

### Each step

One small step at a time:

1. Set it `running`.
2. Run it with `wizard_run`: `command` for your own commands, `human` for what only the user can do (the exact page, what to click, what they should see), `secret` and `to` for a value they paste.
3. Run its `verify` with `wizard_run`. Exit 0 means passed; output showing it did not work means failed, whatever the exit code, so set the step `failed`. For a check only the user can judge, the brief may make their reply the verify.
4. Set it `done` only once its verify has passed.

Query what an API can tell you (logs, metrics, settings) yourself. After the last verify, call `wizard_done` with a one-line outcome that gives the caller what the brief asked back.

A failed step stops the run. Show the log tail and your diagnosis in the chat, then propose a fix step (op `fix`), which the user OKs, edits or aborts. Once it is done, set the failed step `running` again and verify it.

### Secrets

A secret goes only through `wizard_run`'s `secret` and `to`: the user pastes it at a no-echo prompt and it reaches the sink on stdin, never your chat, the log or a command line. The sink is a command (`gh secret set NAME`, `pass insert -m path`) or `env:<file>` (absolute path). Limits:

- The value is one line, under 4095 bytes. A key or certificate of several lines is a `command` step that reads it from the user's file into the sink.
- The sink's output is discarded, so you learn only its exit code: verify without printing the value.

A wizard never opens the password manager or asks for its master password. For a value kept there, name the exact entry and field, and have the user copy it and paste it at the prompt. `wizard_plan` and `wizard_run` refuse a step, a command or a script it names that contains `keepassxc-cli`, `kdbx` or "master password".

### Held by you alone

The code does not check these:

- Run the step's real verify: `wizard_run` accepts any command, and `done` needs none.
- A step a resume marks cut off may have finished or stopped halfway: verify it before running it again.
- After an abort, run nothing and propose nothing until the user asks.
- The master-password check reads the command and the scripts it names by path, not what those call or a path built from a variable: the rule holds there too.
- Never write `plan.json` or the rest of the state directory yourself: `wizard_plan` is the only writer.
