---
name: wizard
description: Start a wizard tab, where an agent walks the user through steps only they can perform. Use when provisioning infrastructure, setting up credentials or CI secrets, using a third-party dashboard, running a one-off migration or cutover, or having the user verify a result. Don't invoke this for steps the agent can perform itself.
---

# Wizard

A **wizard** is a herdr tab, `wizard:<slug>`, with an agent in wizard mode on the left, the plan view at top right and the I/O shell, where every step runs, at bottom right. The wizard agent plans the steps, the user approves them, and the two take them one by one. Its brief, plan and stage log stay in its state directory, which every report names.

Start one for a procedure that needs the user's hands: a secret, a dashboard, a login, an approval, a hardware key, a check by eye. A step you can do yourself, you do yourself.

## In charge of it

A wizard always belongs to a running session in charge of it: the one that starts it. Never hand the user a bare script or a wizard with no session behind it.

- **Before you offer it**, check every assumption you can without the user: the inputs exist, the commands run (a dry run or a read-only call), the access is there, each value has its place. Offer it only once that holds, and put what you could not check in the brief as a step of its own.
- **While it is unfinished**, stay reachable: keep your session and your inbox. Ending or handing over, let your successor take charge first: `wizard_start` with `resume: <slug>` and its own `caller`.
- **When a step fails**, act without being asked: the user reports nothing to you. See `failed:` below.

## Start one

Read the repo first, so the brief holds facts instead of questions: env files and their examples, compose files, framework config, CI workflows (every `secrets.*` and `vars.*` reference is a value to set up).

Call `wizard_start` with `goal`, `brief` and `caller`, your herdr agent name. The wizard agent knows only the brief: the steps in dependency order with what each unblocks, absolute paths, where each value goes, and what you need back. Secret values never go in it. The user can also start one with `/wizard <goal>`, which puts the session they typed it in in charge (one without a herdr agent name gets `owner-<slug>`); `/wizard list` shows the unfinished ones.

It mails `caller`:

- `failed: wizard <slug> at step <id>…`: find the cause in `<dir>/stage.log`, fix what lies outside the wizard (the code, a setting, a missing input), check that the fix holds, then mail `wizard-<slug>` what you changed. Its agent takes the user on from there. Nothing for you to fix (a mistyped value)? Leave it to that agent.
- `done: wizard <slug>: <outcome>. State: <dir>`: check what you can yourself; `<dir>/stage.log` holds what ran.
- `aborted: wizard <slug> at step <id>…`: the user stopped it, not finished. `<dir>/plan.json` and the stage log show what is left. The tab stays open: fix the cause and mail `wizard-<slug>` as above. If the tab is gone or its agent has exited, `wizard_start` with `resume: <slug>` reopens it from the saved plan, as the user's own `/wizard resume <slug>` does.

The tab is the wizard agent's and the user's: it alone closes it. Without herdr, `wizard_start` fails: give the user a numbered checklist instead.

## In the wizard tab

The rest is the wizard agent's.

### The plan

Draft the whole plan with `wizard_plan` (op `set`) from the brief. Every step has an `id`, `title`, `actor` (`you` or `agent`), `why`, `verify` and `risk`, and is one action small enough to verify on its own. A cleanup a step leaves (shred a key backup, revoke a temporary token) is a step of its own, verified gone.

Do every step you can yourself, by command or API: `you` is for what only the user's hands, eyes or accounts can do.

A step that changes real systems (an apply, a deploy, a migration) gets a preflight step of yours before it, which:

- checks every input the change needs, so it cannot stop halfway on a missing key, profile or variable;
- fast-forwards a clean worktree that is behind main, and stops on a dirty or diverged one.

A YubiKey touch or PIN authorizes one named action, in a step of its own. Its `title` names the command and the target (account, cluster, root or files), its `risk` what changes and whether it can be undone: the plan view shows both while the key waits.

Before op `approve`, reread each `you` step as the user: could they do it without thinking? If not, rewrite or split it.

The user approves the whole plan before anything runs (op `approve`). A step needed afterwards goes in with op `add` and an `added` reason, which the plan view shows.

### Each step

One small step at a time:

1. Set it `running`.
2. Run it with `wizard_run`: `command` for your own commands, `human` for what only the user can do, `secret` and `to` for a value they paste.
3. Run its `verify` with `wizard_run`. Exit 0 means passed; output showing it did not work means failed, whatever the exit code, so set the step `failed`. For a check only the user can judge, the brief may make their reply the verify.
4. Set it `done` only once its verify has passed.

A `human` instruction asks for one action, in numbered lines of plain words: where to go (the exact page or window), what to do there, what they will see, and what to type. The `secret` prompt shows only the name, so run such an instruction first, in the same step: where to find the value and how to copy it.

Query what an API can tell you (logs, metrics, settings) yourself. After the last verify, call `wizard_done` with a one-line outcome that gives the caller what the brief asked back. If it says the tab is not closed, do what it says and call it again.

A failed step stops the run. Show the log tail and your diagnosis in the chat, then propose a fix step (op `fix`), which the user OKs, edits or aborts. The session in charge has been mailed the failure: when it mails you a fix it made, tell the user in one line and propose a fix step that checks it. Once it is done, set the failed step `running` again and verify it.

### Secrets

A secret goes only through `wizard_run`'s `secret` and `to`: the user pastes it at a no-echo prompt and it reaches the sink on stdin, never your chat, the log or a command line. The sink is a command (`gh secret set NAME`, `pass insert -m path`) or `env:<file>` (absolute path). Limits:

- The value is one line, under 4095 bytes. A key or certificate of several lines is a `command` step that reads it from the user's file into the sink.
- The sink's output is discarded, so you learn only its exit code: verify without printing the value.

A command that decrypts with SOPS on a pasted age key takes it from `SOPS_AGE_KEY`, with `SOPS_AGE_KEY_FILE=/dev/null` and an empty directory as `XDG_CONFIG_HOME`, so it never falls back to `keys.txt`. The key is a secret like any other, never written in a `command`: store it with `env:<file>`, have the command source that file (`set -a; . <file>`), and delete the file in a cleanup step.

A wizard never opens the password manager or asks for its master password. For a value kept there, name the exact entry and field, and have the user copy it and paste it at the prompt. `wizard_plan` and `wizard_run` refuse a step, a command or a script it names that contains `keepassxc-cli`, `kdbx` or "master password".

### Held by you alone

The code does not check these:

- Run the step's real verify: `wizard_run` accepts any command, and `done` needs none.
- A step a resume marks cut off may have finished or stopped halfway: verify it before running it again.
- After an abort, run nothing and propose nothing until the user asks or the session in charge mails you that it fixed the cause: then propose the fix step, and still run nothing before the user's OK.
- The master-password check reads the command and the scripts it names by path, not what those call or a path built from a variable: the rule holds there too. It skips only lines that start with `#` or `//`: a docstring or block comment that names the password manager is refused.
- Never write `plan.json` or the rest of the state directory yourself: `wizard_plan` is the only writer.
