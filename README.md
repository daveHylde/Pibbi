# Pibbi

Opinionated distribution of the [Pi coding agent](https://pi.dev): behavioral
rules, Matt Pocock's skills suite, roles that select them, switchable model
profiles, subagent roles, LSP/DAP tools bundled in, a dependency doctor, a host setup wizard,
and the tooling Pibbi's own sessions run on (slim payloads, the verify gate,
context-budget compaction, handoff, rewind). Stable at v3.x.

## Install

```bash
pi install npm:pibbi                       # add it: code, skills, agents, roles, themes
scripts/pibbi-setup                        # once per machine: host config, LSP paths, provider notes
pi config                                  # see and toggle each piece
pi update --extensions                     # update to the latest 3.x
pi remove npm:pibbi                        # take it out again
```

Git works too, pin or track the branch: `pi install git:github.com/daveHylde/Pibbi` (and `pi remove git:github.com/daveHylde/Pibbi` to take it out). The two paths load the same package.

Install is the code; the wizard is the machine. Pi runs no post-install script,
so `scripts/pibbi-setup --check` reports what a host is still missing and the
wizard asks before it writes: `pibbi-host.json` (the local skills it hides and
the local resources it vouches for), an optional `pi-lsp.json` for servers
outside `PATH`, jev's Requesty endpoint (`pibbi-host.json` `jev`; default
`https://router.requesty.ai`), a [`forge`](#forge) link in `~/.local/bin`, and a marker so the first-load notice stops. Credentials are
never touched — `/login` and `/model` stay yours.

Inside pi, `/pibbi onboard` is the first-run wizard, and its first question is
the role: who this machine is for. It offers every known role — the shipped
`developer` and `designer` presets plus your and the repository's role files —
and a pick makes the same write as `/role <name>` (switches the session, saves
the role in `role-state.json`, named in the question). Then it covers the model layer:
it detects the provider names in pi's `auth.json` and the set
key variables (`OPENAI_API_KEY`, `OPENCODE_API_KEY`) — names only, never a value —
offers only the profiles that are ready, and asks once; a pick goes through
`/pibbi profile` (switches the session, saves `pibbi.profile` in `settings.json`,
both named in the question). It never logs in for you: a profile without credentials
is reported with the command to run. "Skip, never ask again" stores
`pibbi.onboard.declined`; `--again` re-offers it. The role step follows the same
rules: a role already set in settings is never asked again, and a skipped one
leaves the shipped default active. The report also covers the
statusline (it ships with Pibbi; a duplicate pi-starship install is named) and
points at `/pibbi doctor` for language servers and debuggers. A second run with a
profile set reports "already set" and writes nothing; `--check` prints the plan
and writes nothing.

From then on Pibbi's extensions read their defaults into your `settings.json` and
its absorbed packages' config files only when a key is absent; change a value
and Pibbi leaves it alone.
## What Pibbi is opinionated about

- **Change repositories in worktrees**, on a branch, never in the primary
  checkout — one of eleven shipped [core rules](#core-rules), each switchable.
- **Matt Pocock's engineering flow**, vendored: grill → spec → tickets →
  implement → review → retro, plus TDD, debugging and domain-modeling skills.
- **The role decides the flow**: `developer` by default (the engineering chain,
  all eleven rules, LSP/DAP, jev), `designer` as the second preset.
- **Provider-agnostic**: Pibbi ships no provider of its own; profiles name
  the relays you already use, and account-bound providers stay in your own config.
- **Subagents run on the least capable tier that fits**: cheap for routine
  work, standard for tickets, strong for design, hard bugs and review; a tier
  your profile leaves unset inherits the session, and a dispatch never pins
  `haiku`/`sonnet`/`opus`.
- **Sitrep output** with status marks rendered as Nerd Font icons.
- **One transcript, owned**: an icon-led row per tool call with its
  `reasoning` phrase, framed messages in the same column, `ctrl+o` expansion
  and `/diff` ([transcript](#transcript)).
- **The footer you actually want**: provider glyph, named model, thinking
  level, context and branch, on a machine with no starship config at all
  ([footer](#footer)).
- **The session tooling, absorbed**: payload slimming with lazy tool groups,
  the verify gate (checks on `task_done`, one review at ship), context-budget compaction, handoff/rewind, queued
  messages, a 75-column wrap, the `jev` classifier tool (TypeSafe Jev via
  Requesty; registers only when `REQUESTY_API_KEY` is set) — the extensions
  Pibbi's own sessions run, gated by role and toggleable in `pi config`.
- **No review reply ahead of the push**: a bash call that replies to a PR
  review comment or resolves a review thread is blocked while its branch has
  unpushed commits or was never pushed (`extensions/review-push-guard.ts`).
- **No silent machine changes**: `/pibbi doctor` probes the LSP/DAP deps and
  installs only what you approve, reports dependency pins that drifted from the
  versions Pibbi ships, and names any local extension no package ships (the ones
  a fresh machine would not get).

## What Pibbi deliberately is not

- **Not a provider or model opinion.** No keys, no default-model mandate, no
  web-search provider. Profiles are named presets you switch, and with none set
  Pi's own model and thinking level stand untouched.
- **Not a personal dotfiles dump.** No host names, employer repositories or
  machine paths in the shipped code: what a host needs beyond the defaults comes
  from `pibbi-host.json` and the wizard, so a private overlay stays private.
  Vendored and absorbed third-party code is listed in
  [THIRD-PARTY.md](THIRD-PARTY.md).
- **Not a fork.** It tracks upstream Pi and pins no version, so it can't drift
  from the agent it configures.
- **Not an `AGENTS.md`.** Packages can't ship one and Pibbi never writes yours;
  rules arrive as an extension that injects prompt sections, and a rule you
  already wrote yourself is not injected again.
- **Not a config clobberer.** Updates reconcile the package checkout; your
  `settings.json`, role and profile edits are never rewritten.

## Requirements

- **Pi 1.7.0 or newer** — the release the package is tested against, plus
  whatever `latest` upstream ships (the [CI smoke](#for-contributors) runs both).
- **A Mono Nerd Font** — the only visual requirement, for the
  [status icons](#status-icons). Without one the marks render as plain Unicode,
  which still reads correctly.
- **Optional, for language servers and debugging:** `gopls`, `dlv`, `debugpy`,
  `lldb-dap`, `bash-language-server`, `agent-browser` (the wizard's sign-in),
  plus the servers Pi's bundled LSP profiles
  name (`typescript-language-server`, `rust-analyzer`,
  `lua-language-server`, `pyright-langserver`). `/pibbi doctor` reports which are
  present and installs the missing ones with your consent; nothing else depends
  on them.
- **Optional, for `/herr-nilsson`'s work board:** Go 1.24 or newer. The first
  `/herr-nilsson` builds `tingfinn` with it; without Go herr-nilsson runs without
  tingfinn, the board, and with it the merge train and the dispatcher, which
  also adds open issues to the repo's GitHub project and asks for missing
  Priorities in one card a day.
- **For a repo on Gitea:** `tea` 0.16 with a login for its host, and `jq` for
  [`forge`](#forge)'s `--jq`.
- **Optional, for [copy-last](#copy-last):** one clipboard tool — `wl-copy`
  (Wayland), `xclip` (X11), `termux-clipboard-set` (Termux); macOS and WSL have
  one built in. Pibbi picks whichever fits your session and never installs it.
- **Node.js 22+** only to run the package's own tests and smoke from a checkout.

## Turning pieces on and off

Every piece is separately switchable, and no switch rewrites another:

- `pi config` — enable or disable any loaded extension, skill, prompt or theme
  (Tab switches personal/project scope).
- Pi's `packages` filter (settings) — narrow what the package contributes, using
  Pi's glob idiom: `["extensions/*", "!extensions/status-icons.ts", "skills"]`.
- `/role [name]` — swap the whole selection: skills, rule sections and the
  bundled LSP/DAP tools, per [Roles](#roles).
- `pibbi.coreRules.disabled` — drop individual rule sections while the rest
  keep working, per [Configuring rules](#configuring-rules).
- `pibbi.tmpClean` — off by default; `true` lets
  [`tingfinn tmp-clean`](tingfinn/README.md#cleaning-tmp) delete ended sessions'
  temp folders and old leftovers in `/tmp`.
- `pi remove git:github.com/daveHylde/Pibbi` — all of it, gone.

## Request cost (slim)

`extensions/slim.ts` keeps every tool installed but cuts what each request
costs: short descriptions and rule bullets for the tools Pibbi ships, a lean
default loadout (read, bash, edit, write, grep, find, ls, Agent,
ask_user_question, task_done, verify_gate, enable_tools, memory_search,
memory_add and the lsp tools) with every other tool in a lazy group (`chrome`, `dbg`,
`workflow`, `jev`, `memory`, `mcp`, `todo`, `recall`, `agents`, `session`,
`web`) that the model declares with `enable_tools` when it needs it (its
description lists the lazy groups). claude-bridge fixes its tool list for a
whole run, so an enabled tool can be missing until the next prompt: a second
`enable_tools` for the group, its tools unused, has the agent end its turn, and
one prompt then says they are ready (none after Esc; a session without a UI runs on
without the tool). A group also turns on by itself: when a
loaded skill names one of its tools, `agents` when an Agent runs in the
background, `recall` after compaction; /resume and /reload keep what is on.
pi-lsp's diagnostics after an edit need no lsp tool. Then a
300-line default for `read`, a skill index with every description whole followed by one line naming the slash-only skills
(`disable-model-invocation`), so rules that cite `/shippediduda` resolve, bash
output cut to head + tail with the full log on disk, rarely used todo/Agent
parameters dropped, pi's `<tools>` list and "Be concise" line dropped and its
`<docs>` block cut to one line, and the long memory and Chrome blocks other
extensions append shortened or dropped.
Measure it with `pi -p --no-session --mode json "reply ok"` (usage `cacheWrite`).

Everything personal lives in `pibbi-host.json` in the agent dir (see
`config/pibbi-host.example.json`), never in Pibbi:

| Key | Effect |
|---|---|
| `hiddenSkills` | Skills kept out of the index (`/skill:name` still works); `prefix*` matches. |
| `hiddenSkillsByPath` | Hidden only inside a checkout: `[{ "path", "skills" }]`; a trailing `*` on the path covers its worktrees. |
| `hiddenSkillsOutside` | Hidden everywhere but the named paths: `[{ "paths", "skills" }]`. |
| `lazyGroups` | The groups that start undeclared (replaces the default set). |
| `toolGroups` | Extra groups for tools Pibbi does not ship: `{ "name": { "tools": ["x_*"], "about": "…" } }`. |
| `descriptions` / `guidelines` | Short descriptions and rule bullets for any tool; they win over Pibbi's. |

**Drift.** Pibbi ships `config/slim-baseline.json`, hashes of the upstream text
slim shortens. When a Pi or package update changes that text, slim writes
`slim-drift.json` to the agent dir at a session's first prompt and — from a dev checkout
(Pibbi installed from a local git clone) — fixes it silently in the background:
a worktree on `slim-sync/<pi version>` off the default branch (made without
`wt`'s hooks, so the install never moves), a headless fix
agent on the session's own model (`PI_PROVIDER`/`PI_MODEL`), the typecheck and
tests (through `heavy` when it is on `PATH`, at most 30 minutes), the accepted baseline, then a push and a PR. It never commits to the
default branch, opens nothing while a `slim-sync/*` PR is open, and retries the
same drift set only after a 6-hour cooldown, whatever other sets it tried since
(state in `slim-sync-attempt.json`). A subagent starts none and leaves
`slim-drift.json` alone. One run at a time: a second one says another is active
and exits 2 without running, and does not count towards its set's cooldown.
The fix is automatic, so it stays quiet; slim notifies only when it cannot act:
from a plain package install (it only reports the drift), when a retry stayed
dirty after the cooldown (it asks for `/slim-sync`), or when the fix cannot
start. `/slim-sync` runs it on demand; its log is
`~/.local/state/slim-sync.log`. A leftover `slim.ts` in the agent dir's
`extensions/` is a twin `/pibbi doctor` names: delete it.

## Updates and the changelog

After `pi update --extensions`, the next fresh launch shows Pi's "Extension
Updates" block with the [changelog](CHANGELOG.md) entries newer than the version
you ran before. Only the package's own files change: the update reconciles the
checkout and leaves your settings, roles, profiles and rule toggles as they are.
Each change writes its entry as a file in [`changelog.d/`](changelog.d/README.md); a
release bumps the version and joins them into the changelog in one commit — the
maintainer checklist is [`docs/RELEASE.md`](docs/RELEASE.md).

### Session state

Each session with a user publishes `~/.local/state/pibbi/sessions/<pid>.json`
(`$XDG_STATE_HOME` if set): the Pibbi commit it loaded and the one installed, its
herdr pane, whether it is an agent session (its pane claimed a mailbox other than a `ci-` one), since
when it is idle, and whether a restart would lose nothing (`safe`, with
`reasons`). It is not safe in a turn, with queued messages, an open question or
wizard, unsent text, running subagents or verify gate, a finished subagent whose
result has not reached the session (waited for at most ten minutes), or while a bash tool call
or `!` command runs, which would die with pi; what a command left in the
background survives. A check that fails counts as not safe. An idle session also
notices an update within ten seconds and says to restart. A reader must match
the file's `started` against the process's start time, so a crashed session's
file is not taken for a live one. `/pibbi doctor` lists the sessions on old code.

## Core rules

Pi packages cannot ship an `AGENTS.md`, so Pibbi's rules ship as an extension
(`extensions/core-rules.ts`) that appends one system-prompt section per rule on
every run. Sections are mutated, not the whole prompt, so Pi patches only what
changed and the prompt cache survives — and turning one rule off costs one
section, not all of them.

Exactly these eleven rules ship. Ten are on by default and stay under 6300 B of
always-on context (`test/core-rules.test.ts`); `retro-notes` is opt-in and adds
one line. Your own `AGENTS.md` need hold only personal rules.

| Id | Section tag | Rule |
| --- | --- | --- |
| `worktree-changes` | `pibbi_worktree_changes` | Change repos only in a worktree on its own branch, through the repo's worktree tool (e.g. `wt`); the primary checkout stays clean. After a merge to main, a repo's local binary is rebuilt from the main checkout. |
| `process-waits` | `pibbi_process_waits` | Wait only on processes you started — capture the PID at launch and `wait $pid`; never `pgrep -f`/`pkill -f` a pattern, since other sessions share the machine. Where there is a `heavy`, every test run and build goes through it, however small; lint, format and type checks run directly. On a usage-limit or rate-limit error, stop, report the reset time and never retry; resume, stopped subagents too, on your word, on tingfinn's reset message, or once the session runs again on that provider (after an account swap, say), since the limit is then lifted; if a subagent hits it again, wait for your word or tingfinn's message. |
| `user-input` | `pibbi_user_input` | Route all user input through the ask-user tool, batched into one self-contained call, never prose; a skill's markdown question format (grilling's `❓ Q1 … ➡️`) becomes one card per question, recommended answer first; offer `grill-me`/`grill-with-docs` only when the task is unclear; a card closed without an answer is neither yes nor no, comes back when the session would otherwise stop, and not by itself after two closes; with no user present, take the recommended option and report it. |
| `output-style` | `pibbi_output_style` | Report in sitrep style: bottom line first, fragments; at most four status-marked lines of ≤15 words, no routine passes, file lists or recaps; ➜ says where the session stands and suggests the agent's next step as a command you could send (`PR merged — next /retro`), never a task for you. |
| `subagent-dispatch` | `pibbi_subagent_dispatch` | Dispatch each subagent on the least capable tier that fits — cheap for routine work, standard for tickets, strong for design, hard bugs and review; a tier the active profile sets is passed as the dispatch's model (the rule lists them), an unset one inherits the session; a ticket and its fixes go to `Implementer`, whose model code picks; pin another model only when the task demands that exact model. |
| `main-thread-writes` | `pibbi_main_thread_writes` | Main thread writes; subagents read and review — delegate searches, web and long docs (quick library lookups stay in main), browser work and hard bugs; one Explore call orients before an edit; general-purpose subagents only make fully specified mechanical writes and `Implementer` builds tickets, open reading goes to Explore or Researcher; a design still being shaped is finished in main first, then built once by one fresh agent given only the spec path (never a resumed fork), a two-repo change built in one repo and ported to the other, and a mid-build requirement queued for the next batch; run the tests of the piece while working; the verify gate picks the check at ship and reviews, then each fix made after that. |
| `one-slice` | `pibbi_one_slice` | One ticket or vertical slice per session; never plan and implement in the same session; hand off after three failed attempts at one bug. |
| `live-changes` | `pibbi_live` | Right before a live change, blockers and locks are checked and its deletes previewed; anything the ticket or instruction does not name stops the session, and a missing preview is said first. |
| `human-steps` | `pibbi_human_steps` | Work only the user can do becomes a `ready-for-human` issue in that repo, filed before the session ends and linked in the final reply; a `ready-for-agent` issue that turns human-only moves to `ready-for-human`. |
| `smallest-change` | `pibbi_smallest_change` | Smallest complete change — no "for later" code; finish every caller, test and fixture it breaks; fix root causes once. |
| `retro-notes` | `pibbi_retro_notes` | Opt-in, off by default: when the goal is done, or before a handoff, sweep once with `/retro note`; process improvements (rules, docs, checks, tooling) go to a retro note (a `needs-triage` issue), never a side PR or another issue (product bugs still get issues). Ships only with `"pibbi": { "retroNotes": true }` (agent or project settings; an old `{ "dir" }` object still counts); Clibbi injects the same line when `CLIBBI_RETRO_NOTES=1`. See [Retro notes](#retro-notes). |

### Configuring rules

Each section is independent and can be disabled in Pi's settings
(`~/.pi/agent/settings.json`, or project `.pi/settings.json`). Project settings
override agent settings:

```json
{
  "pibbi": {
    "coreRules": {
      "enabled": true,
      "dedup": true,
      "disabled": ["output-style", "pibbi_worktree_changes"]
    }
  }
}
```

- `enabled` — `false` ships no Pibbi rules at all. Default `true`.
- `disabled` — section ids or tags to drop. The other sections keep working.
- `dedup` — default `true`. A section is skipped when a loaded context file
  (`AGENTS.md`, …) already carries one of its marker phrases, so
  your own copy of a rule is not injected on top of it. Set `false` to always
  inject Pibbi's wording.
- `pibbi.retroNotes` — `true` (an old `{ "dir": "<path>" }` object still
  counts; notes are issues now, so `dir` is unused) ships the opt-in `retro-notes` rule (a sibling of `coreRules`, not
  inside it). Default off.
- `pibbi.retroRepos` — the repos the automatic retro covers (Retro notes, below).
  Unset, Pibbi alone.

A malformed value is ignored with its default, so a bad config never breaks a
session.

Pibbi deliberately does not ship an `AGENTS.md` and never writes to yours:
updates ship freshly through the package, your edits stay yours.

## Roles

A role says what a session is for. It selects which of Pibbi's own skills,
prompt templates, extensions and rule sections apply, and it can also remove
tools, drop system-prompt sections, set a thinking level and add instructions.
Two presets ship, and `developer` is the default.

| Role | Skills | Rules | Extensions |
| --- | --- | --- | --- |
| `developer` (default) | `engineering`, `productivity`, `misc`, `in-progress`, `pibbi` | all eleven | icons, LSP, DAP, jev |
| `designer` | `productivity`, `misc`, plus `catch`, `herr-nilsson`, `merge-train`, `wizard`, `grill-with-docs`, `domain-modeling`, `spec-branch`, `auto-handoff` | `user-input`, `output-style`, `live-changes` | icons |

With `designer` as your role, tingfinn's Priority board shows only the issues
labelled `design` (see `tingfinn/README.md`).

- `/role` rotates to the next role, `/role <name>` picks one, `/role list`
  shows every role, marks the active and the default one, and lists any
  problem in the role files.
- A switch applies to the running session at once and is saved for you in
  `~/.pi/agent/role-state.json`, so the next start comes up in that role.
- `/role-session [--role r] [--model m] [--thinking t] <file> [focus]` (tool
  `role_session`) starts a clean session that reads `<file>` and continues,
  with the role pinned to that session only: your saved role is untouched, and
  resuming the session keeps the pin. The model (`provider/id`, or a bare id
  that prefers the current provider) and the thinking floor (a higher level
  stays) apply before the role. When either fails, no role is pinned and the
  new session starts no work. Context handoffs are not this: they use
  `handoff_session`.

The active role is, in order: the role a `/role-session` carried in, the role
pinned to the session, your saved role, the role a repo marks `default: true`,
`developer`. It shows in the footer, dim, on every run and switch.

### Defining and editing roles

A role is a Markdown file `<name>.md`: a frontmatter block, then an optional
body appended to the system prompt on every run. Roles are read from three
places, later ones replacing a same-named role whole (fields are not merged):

1. the package's `roles/` (the presets),
2. `~/.pi/agent/roles/` (your roles),
3. `<repo>/.pi/roles/` (the repository's roles).

```markdown
---
description: Reviews only.
skills: code-review, codebase-design
rules: output-style
extensions: icons
thinkingLevel: high
tools: bash, dbg_*
---
Review the diff you are given. Do not edit files.
```

- `skills` take skill names or `suite:<suite>` (`suite:engineering`); `rules`
  take a rule id or its section tag; `extensions` are `icons`, `lsp`, `dap`,
  `jev`; `prompts` match a Pibbi prompt template by name (see [Skills](#skills)).
  `!x` excludes, an omitted key selects everything, an empty one selects nothing.
- `tools` lists tool names or `*` patterns to remove; `sections` lists
  system-prompt section ids to drop.
- `thinkingLevel` overrides the profile's level while the role is active.
- `context: minimal` also drops the repository's own context files (`AGENTS.md`;
  your agent-dir ones stay) and every non-Pibbi skill the role does not list.
- `default: true` makes a repository role the default for people who have not
  picked one; more than one default is a problem `/role list` reports.

To change a preset, copy it into `~/.pi/agent/roles/` under the same name and
edit the copy: it replaces the preset, survives package updates, and a switch
never rewrites it. `node --experimental-strip-types extensions/roles.ts [repo]`
checks a repository's role files and exits non-zero on a problem, for CI.

Roles layer on top of Pi's native resource filters: Pi first loads what its
`packages`, `extensions`, `skills` and `prompts` settings allow, then the role
narrows that set. A role can remove a resource Pi loaded, never add one Pi
filtered out. Outside `context: minimal`, skills outside the package (your
`~/.agents/skills/`) are never filtered, and neither are the `builtin:` Pi
extensions. A `/skill:` or Pibbi prompt template outside the role is answered
with a note naming the role file to edit instead of expanding.

## Profiles

A profile is the model layer: a named provider, model id and thinking level.
Roles pick the flow, profiles pick the model, and the two are orthogonal — any
role runs on any profile. `/pibbi profile` prints the active profile, its model,
its dispatch tiers and every known profile; `/pibbi profile <name>` switches the
running session and persists `pibbi.profile` in `~/.pi/agent/settings.json`, so
the next start comes up on it (a project `.pi/settings.json` still wins inside
that project). Every session start rests on the profile — a new session, a
reload, a resume and a fork alike — unless Pi was started with an explicit
`--model`, so a session launched on a tier keeps it, and a subagent, which
starts on its dispatch's tier, keeps that too; `/pibbi profile <name>`
applies either way, and `/model` inside a session still wins for that session:
a profile is a starting point, not a lock.

Two thin relay defaults ship — a model id and a thinking level only, no keys
and no rotation machinery:

| Profile | Provider | Model | Thinking |
| --- | --- | --- | --- |
| `opencode-go` | `opencode-go` | `glm-4.6` | `medium` |
| `openai` | `openai` | `gpt-5.4` | `medium` |

With no `pibbi.profile` set, Pibbi leaves Pi's own model and thinking level
alone. A profile whose model is not in your catalog, or whose provider has no
credentials, leaves the session's model alone and says which profile and model
it could not use.

Dispatch tiers resolve through the profile: `cheap`, `standard` and `strong`
are capability names, and a tier settings do not override inherits the profile's
own model. Each tier the profile declares is listed with its `provider/model`
in the [`subagent-dispatch`](#core-rules) rule, so a dispatch on that tier
passes it as `model`; a subagent on an undeclared tier follows the session. A
ticket's [`Implementer`](#implementer) gets the standard tier from code.

### Defining and editing profiles

Profiles are settings, beside `pibbi.coreRules`:

```json
{
  "pibbi": {
    "profile": "opencode-go",
    "profiles": {
      "opencode-go": { "thinkingLevel": "high" },
      "work": {
        "provider": "openrouter",
        "model": "typesafe/jev-1.13",
        "thinkingLevel": "medium",
        "tiers": {
          "cheap": { "model": "typesafe/jev-1.13" },
          "strong": { "provider": "openai", "model": "gpt-5.4", "thinkingLevel": "high" }
        }
      }
    }
  }
}
```

- A new name is a new profile; `provider` and `model` are required, while
  `thinkingLevel` may be left out to keep the level in effect.
- An entry with a shipped profile's name edits that profile field by field: the
  example above keeps `opencode-go`'s provider and model and raises only its
  thinking level. Because the edit lives in your settings, it survives a switch
  to another profile and back.
- `tiers` declares only what diverges. `cheap` above changes the model and keeps
  the profile's provider and thinking level; `standard` ships no override at all,
  so it runs the profile's model.

## OpenCode Go key rotation

`vendor/pi-opencode-go-rotation/` is
[`@lnilluv/pi-opencode-go-rotation`](https://www.npmjs.com/package/@lnilluv/pi-opencode-go-rotation)
1.6.0: add several OpenCode Go keys with `/opencode add <name> <key>` and it
rotates to the next one on a 429 or a stalled stream; `/opencode home <n>` keeps
it on key n while that key is free. Pibbi's copy carries recorded patches to the
stall watchdog (a stall rotates once and continues the turn instead of ending
it; on a free home key it continues on that key); see
[`PATCHES.md`](vendor/pi-opencode-go-rotation/PATCHES.md). Without keys it does
nothing. On by default; turn it off in `pi config`.

**If the npm package or an older local copy is installed, remove it first**
(`pi remove npm:@lnilluv/pi-opencode-go-rotation`, or the path entry). Two copies
rotate on the same 429 and Pi renames the second `/opencode` to `/opencode:1`;
`/pibbi doctor` reports either one as a twin.

## Subagents

Subagents run on the least capable tier that fits: cheap for routine and
mechanical work (status and CI checks, mail routing, codegen, renames, fixtures,
Explore lookups, wizard runs), standard for ticket implementation, strong for
design, hard bugs and review. A tier the active profile declares is passed as
the dispatch's `model` — the [`subagent-dispatch`](#core-rules) rule lists each
declared tier with its `provider/model` — and a tier it leaves unset passes no
model override, so the subagent runs on the session's provider/profile and its
custom thinking level. An `opencode/GLM` session with no tiers spawns GLM
subagents; no unrelated provider quota is touched. Pibbi's
[agent types](#the-agent-types-pibbi-ships) leave the model to the dispatch, and
the policy is that rule plus this guidance (only `Implementer` is also enforced
by code):

- Never pin provider-tier fuzzy names (`haiku`, `sonnet`, `opus`) or a literal
  model in a dispatch beyond the tier line: capability, resolved through the
  active profile, and never a provider name decides the dispatch.
- Pin a model only when the task genuinely demands that exact model, and say
  why. A `provider/modelId` pin resolves through any provider with a key, which
  is how a session on one relay quietly spends another provider's quota.
- Thinking level follows the session's custom level, not an Anthropic tier
  mapping; nothing in the policy maps one provider's tiers onto another's.

### Implementer

A ticket's implementation, and every fix round on it (review findings, verify
gate findings, failed checks), is dispatched as the `Implementer` agent type:
all tools, and no model of its own. Code sets the model when it is dispatched,
so no rule has to be remembered:

- A dispatch without `model` runs on the active profile's `standard` tier
  (model and thinking), whatever model the session runs on. The profile is read
  at each dispatch, so a `/pibbi profile` switch moves the next one.
- A profile that sets no `standard` tier leaves it on the session's model.
- The tier's exact `provider/model` must be in the model catalog with
  credentials. If it is not, nothing starts and the reason names the profile,
  the tier and the model: no near match and no other provider is used.
- An explicit `model` is kept: it is for a task that demands that exact model.
- A resumed agent keeps the model it ran with, also after a profile switch.

This holds for the `Agent` tool (a hook in `extensions/profiles.ts` sets the
model) and for `agent()` in a `SubagentWorkflow` script. A script's spawn
passes no hook, so Pibbi loads pi-subagents through `extensions/subagents.ts`,
which sets the tier where every spawn starts; a script's own `effort` wins over
the tier's thinking level. Reviewers, Diagnoser and hard bugs stay where they
were.

### What a subagent sees

Subagents are specialists, so they get minimal context by default:

- Core rules: only `worktree-changes`, `process-waits`, `user-input`,
  `live-changes` and `smallest-change`. The orchestration rules (`output-style`,
  `subagent-dispatch`, `main-thread-writes`, `one-slice`, `human-steps`,
  `retro-notes`) are main's.
- No Pi docs block and no memory policy; harness and memory questions are main's.
- Pibbi's Explore, CombinedReviewer, StandardsReviewer, SpecReviewer, Researcher
  and Browser load no skill index (`skills: false`); Diagnoser loads its one skill.
- Explore, Diagnoser and the reviewers get the read-only `lsp_*` tools; they
  share the main session's warm language servers.

A subagent is recognised by the `<active_agent name="…"/>` marker
pi-subagents puts in its prompt.

### The agent types Pibbi ships

Pibbi's agent types are the files in `agents/`, which pi-subagents loads from
the package (`pi.subagents.agents` in `package.json`): Explore, Diagnoser,
Implementer, Researcher, Browser and the three reviewers. A file of the same
name in your own agent directory or `.pi/agents/` overrides Pibbi's.

The tier policy for every type but `Implementer` is the shipped rule plus this
section. If you eject or copy an agent to customize it, leave `model:` and
`thinking:` out of its frontmatter: agent frontmatter wins over what an `Agent`
dispatch passes, and an `Implementer` copy that pins a model leaves the standard
tier. The session's model and its tiers come from the
[active profile](#profiles), so switching profiles moves every subagent that
pins none.

## Agent slots

Every working agent on the machine takes an agent slot, a main session or a
subagent, and waits in line when none is free. An idle one holds none. The
machine file's `agent` number says how many there are (`scripts/slots.ts
status`); `extensions/agent-slots.ts` takes and gives them back.

- A session keeps its slot while its command runs, or waits as a heavy job, and
  gives it back when its run ends. A killed process's slots are free at once.
- A session waiting for subagents (`Agent`, `get_subagent_result` with `wait`,
  `verify_gate`) lends its slot to the first of them, and waits in line when it
  goes on.
- A turn you type never waits, also when the machine is full; one started by
  mail, CI or a finished subagent does. Mail typed into the pane is told apart by
  how it begins (`scripts/agent-mail.ts`). Typing a message ends a wait.
- herr-nilsson has one reserved slot outside the number; its subagents are
  ordinary agents.
- One that has waited 10 minutes goes first.

A waiting session says `waiting for an agent slot (3 ahead)` in its status line,
a waiting subagent in its row. Esc stops waiting. When the slot command or its
files cannot be used, the agent works on without a slot and says so once.
`PIBBI_AGENT_SLOTS=off` turns the whole thing off.

Not counted: a subagent run with `isolated: true` or `extensions: false`, one
whose definition's `extensions:` list leaves out `agent-slots`, and any pi
started with `--no-extensions`.

### Heavy jobs

On a machine with dotfiles' `heavy`, every test run and build goes through it,
however small, in every repo (the `process-waits` [core rule](#core-rules));
lint, formatting and type checks run directly. A heavy job takes no slot number
but room: cores and memory, by its size.

| Size | S | M | L | XL | XXL |
| --- | --- | --- | --- | --- | --- |
| Cores | 2 | 4 | 8 | 12 | 16 |
| Memory (GB) | 2 | 4 | 8 | 16 | 32 |

- **Size.** From the earlier runs of the same command in the repo, else of the
  same kind of command, else L. `heavy` says which and why.
- **`--size`.** `heavy --size M <cmd>` states the smallest size the job may get,
  for work that cannot be measured (in a container, say). Its earlier runs may
  raise it, never lower it.
- **`--max`.** `heavy --max M <cmd>` states the largest size the job may get,
  for a job known to be light although its records say otherwise (a mostly idle
  VM, say). `heavy` says both sizes when it caps one. A job is not held to
  its size's memory, so too low a maximum can overfill the machine. It is not
  below `--size`.
- **Room.** A job starts when its cores and memory both fit beside the running
  ones. Part of the room is for S jobs only, and no larger job counts for more
  than the rest. A later job that fits passes one that does not, until that one
  has waited 10 minutes.
- **Running.** The job is held to its cores and reads their number in
  `HEAVY_CORES`. A `heavy` inside it runs in the same job.
- **Cap.** Whatever its size, a job may use 4096 processes and threads, 24 GB
  of memory and 4 GB of swap. One that reaches either limit is stopped whole;
  `heavy` says which on its error output and exits 137.
- **A machine's numbers** are `room` in `~/.config/slots/<hostname>.json`
  (dotfiles' `slots/.config/slots/`): `cores`, `memoryGb`, and `small`, the part
  for S. The sizes are `SIZES` in `scripts/heavy-size.ts`.

`scripts/slots.ts status --json` gives the room taken and each running or
waiting job. Without a `room` or a usable slot command, `heavy` runs a fixed
number of jobs at once.

### Tests and builds take a slot by themselves

In a Pi session with `heavy` on PATH, each command of the bash tool is rewritten as it runs: `heavy` goes directly
before each test and build, after env assignments, before `timeout` and after a `flock` lock
(`cd x && CI=1 heavy timeout 600 npm test`), for the main session and every subagent
([`extensions/heavy-in-front.ts`](extensions/heavy-in-front.ts)). It works with pi-rtk-optimizer, whose command the
slot goes in front of. The tool call and its row keep the command as the agent wrote it. `!` commands are not
rewritten.

- The list of tests and builds is [`scripts/heavy-rewrite.ts`](scripts/heavy-rewrite.ts). Lint, formatting and type
  checks are not on it.
- Unchanged: a command that has `heavy`, anything in quotes, `$(...)` inside quotes or a heredoc (`bash -c 'npm test'`:
  type `heavy` there yourself), and a command that cannot be read for certain.
- Jobbi's integration tests and `check:fast` take their slot themselves. `nx` `test` targets and `check:fix` get `heavy`
  only where every project or file is named in full and none can be the integration tests, and a command that `cd`s
  into them is unchanged.
- The wait for a slot counts against a timeout on the tool call, not against a `timeout` in the command. A rewritten
  command that reaches the call's timeout says so in its result.
- `heavy` writes its own lines (size, waiting) to stderr, so a command with `2>&1` shows them in its output.
- A command of over 30 seconds that kept more than 2 cores busy outside a `heavy` job is a line in
  `~/.local/state/heavy/unwrapped.jsonl`, with each program's name and at most a subcommand from a fixed list or the
  script an interpreter runs, never another argument. It is measured where the command has a scope of its own (below):
  not on macOS, nor in a session that itself runs in a `heavy` job.
- `"pibbi": { "heavyInFront": false }` in Pi's `settings.json` turns it off.
- Other harnesses: `heavy --rewrite '<command>'` prints the command to run.

## Command caps

A bash command has a **cap**: 2048 processes and threads, 12 GB of memory and 2 GB of swap. A command that reaches it
is stopped with everything it started, detached processes included, and its result keeps the output so far and ends
with the limit it reached. When the machine itself ran out of memory, the result says that instead. This holds for the
main session and every subagent, `isolated` ones too ([`extensions/command-cap.ts`](extensions/command-cap.ts)).
`!` and `!!` commands, the verify gate's checks and what a wizard step runs have the same cap.

- A verify gate check stopped at its cap (the command's, or its heavy job's) is not a failed test: the round counts as
  not verified, and the report says which limit.
- A wizard step stopped at its cap says so in its stage log, also when no session waits for it any more.
- Each command runs in a systemd user scope of its own, `pibbi-cmd-<id>.scope` in `agents.slice`, with a higher OOM
  score than the session, so the kernel takes a command first.
- In [herdr](https://herdr.dev), the scope is bound to herdr's: what a command leaves running ends when herdr's scope does.
- Aborting or timing out a command, or interrupting a wizard step, ends everything in its scope, also a process that
  left its process group.
- A command inside a capped command shares that cap. A heavy job has a scope of its own.
- A command left in the background is stopped at the cap too, and its session gets one message with the command and
  the limit: an idle session starts a turn on it, a working one reads it at its next step, without losing what it is
  doing. None for a command that ends by itself or that the session stops, or whose result already said so, and none
  to a session that has ended. A finished subagent that is kept for resume gets the message without a turn, and reads
  it when it is resumed; its parent is not told.
- A background command that runs out of memory after its Pi has exited leaves a failed unit; the next Pi to run a
  command clears it.
- Without a user systemd (macOS, Windows, most containers) a command runs as before, without a cap.

## Heavy jobs on another machine

A heavy job that waits for room here can run on a second machine instead. Set
`"away": "<ssh host>"` in the machine file (`~/.config/slots/<hostname>.json`, or
`SLOTS_MACHINE_FILE`); without it nothing changes. It also needs the `heavy`
script that calls `scripts/heavy-away.ts`, and Pibbi installed on the other
machine.

- Only the jobs listed in `scripts/away-jobs.ts` move.
- The other machine gets the working tree as it is, with uncommitted and
  untracked files and without ignored ones. A job stays here when a `.env` file
  would be sent (one git does not ignore, a tracked one included, or one in a
  commit that is not on origin), and in a tree with a submodule or a sparse
  checkout. With an ignored `.env` file it moves, without the file.
- Output, the exit code and the result files the list names come back.
- A lost connection puts the job back in line here.

`scripts/heavy-away.ts`'s header says how the two ends talk.

## Status icons

Pibbi's output-style rule has the model lead each reply line with a status
mark. `extensions/status-icons.ts` renders those marks as filled-circle
Nerd Font icons, colored by status:

| Mark | Icon | Color | Means |
| --- | --- | --- | --- |
| `✔` | `nf-md-check_circle` (U+F05E0) | green | done |
| `ℹ` | `nf-md-information` (U+F02FC) | yellow | be aware |
| `✘` | `nf-md-close_circle` (U+F0159) | red | not done / error |
| `➜` | `nf-md-arrow_right_circle` (U+F0056) | blue | session status and suggested next agent step |

**Requirement: a [Nerd Font](https://www.nerdfonts.com).** That is the only
setup — no terminal configuration, no font mapping, nothing to install for
Pibbi itself. Use a **Mono** Nerd Font: it keeps private-use glyphs one cell
wide, which is the width Pi's renderer assumes, so wrapping and padding stay
correct. Without a Nerd Font the marks render as boxes.

A reply that opens with prose instead of a status mark still leads with an
icon on that first prose line: the green ✔ when the reply carries status marks
further down (a final sitrep's bottom line), else the information icon in blue
(a progress note).

The swap is display-only and covers assistant replies: the session and the
model context keep the plain Unicode marks, so transcripts, exports and
non-Pi clients (without such a hook) still read normally.

Terminal-specific tweaks are yours, not Pibbi's. Ghostty users who prefer the
icons drawn two cells wide (non-Mono symbol font) add their own mapping and a
gap follows from it, for example:

```ini
font-codepoint-map = U+F05E0,U+F02FC,U+F0159,U+F0056=Symbols Nerd Font
```

Pibbi ships no such mapping.

## Transcript

`extensions/tool-rows.ts` owns how a session looks: one icon-led row per tool
call, and user messages, replies and Pi's plain notices in that same column.

- **One row per call.** A dimmed, borderless line: the Nerd Font glyph for
  the tool family, the call's
  `reasoning` phrase, then a right-aligned summary — `3 lines`, `+12/-4`,
  `42 matches in 8 files`, bash's elapsed time or a red `exit 2`. A running
  call shows its icon three times in a row, a bright-mid-faint shade
  bouncing back and forth across them, with a live elapsed time. A settled
  call with work still running behind it — a background subagent, or a
  process a bash call left running (`cmd &`; found by a `PIBBI_TOOL_CALL`
  env marker, Linux only) — gets a slow dim pulse instead, until that work
  ends. On a wide terminal its right column shows that work live: the
  subagent's current tool, or the last line it is thinking or writing, or
  the last line of the log file the bash job redirects to (`> file`). That
  row is the subagent's only live surface: the shipped `subagents.json` sets
  `widgetMode` to `off`, so pi-subagents' widget above the editor does not
  repeat it. Pi's working indicator in the editor border is three dots with
  the same bouncing shade. While tools run it hides:
  it marks the model at work, the rows mark the tools. Rows never wrap: they
  fit the width and truncate with `…`.
- **A required `reasoning` argument.** Every built-in tool Pibbi re-registers
  (`read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`) carries one, described
  to the model as the goal of the call rather than a restatement of it. A call
  without it fails validation, so the row always says why the tool ran.
  `codemode` states its goal in a leading `// @reasoning: <goal>` line instead,
  because the tools a script calls are not model-visible.
- **Frames.** A user message is a full-width band with a dim chevron in the
  icon column; replies sit in the centre column (75 cells wide); a wide
  terminal gets an `HH:MM:SS  duration` gutter on the left (a subagent's
  row adds its tokens in thousands and its tool calls after it, room
  permitting) and a file-name
  column on the right for `edit`/`write` rows. Pasted clipboard images show as
  `[img1]`, `[img2]` in the input and the transcript while the model still
  receives the path; while the draft holds them, a small thumbnail of each sits
  above the editor, labelled, so you see what goes out before you send it
  (kitty, Ghostty, WezTerm and iTerm2; other terminals show the labels only).
- **Expansion.** `ctrl+o` expands the row under the cursor: bash's command and
  output, a `write`'s content with line numbers, an `edit`'s colourised diff,
  any other tool's result text. Loading a skill never expands.
- **Last turn's diff.** `/diff` and `ctrl+shift+o` post every `edit`/`write`
  diff from the last agent run, file by file; with none it says so.
- **`!!` output you can dismiss.** `!!cmd` streams its output tail into a panel
  above the editor instead of a chat card (`extensions/bang-panel.ts`). Esc
  aborts it while it runs; after it finishes, Esc closes the panel. That first
  Esc is the panel's even while the agent is working: it never also interrupts
  the turn, the next one does. Nothing is saved to the session. Single `!cmd` keeps Pi's card.

**Requirement: a [Nerd Font](https://www.nerdfonts.com), Mono** — the same
requirement as the [status icons](#status-icons). The row glyphs are Nerd Font
Material Design codepoints, so a Mono Nerd Font keeps them one cell wide and
the icon, text and gutter columns line up. Without one the rows draw boxes.

**Delete any other `tool-rows` extension.** Pi treats a second registration of
the same tool as an error for the second extension, so Pibbi's copy and a
personal one cannot coexist — delete the other file or directory
(`~/.pi/agent/extensions/tool-rows/` for the common case). `/pibbi doctor`
names the twin when it finds one.

The extension imports the host's renderer components, which cannot be mirrored
as types, so `extensions/tool-rows.ts` sits outside `npm run typecheck` the way
`vendor/` does — `npm run smoke` loads it into a real session instead. Its pure
half, `extensions/tool-rows-lib.ts`, is typechecked and unit-tested.

Ported from [`@mobrienv/pi-tidy-tools`](https://github.com/mikeyobrien/pi-tidy-tools)
0.5.4 (MIT); the notice is in [`THIRD-PARTY.md`](THIRD-PARTY.md).

## Ask-user cards

Pibbi's `user-input` rule routes every question through the ask-user tool, and
the card is Pibbi's too: `vendor/rpiv-ask-user-question/` is
[`@juicesharp/rpiv-ask-user-question`](https://www.npmjs.com/package/@juicesharp/rpiv-ask-user-question)
2.16.0's published tree with seven patches, recorded in
[`THIRD-PARTY.md`](THIRD-PARTY.md).

The card is a **band across the whole terminal**, the way Pi's dock is: its rules
run edge to edge, its closing border is gone, and every line of text keeps the
transcript's 3-cell icon column and 75-cell center — so labels start where reply
text starts and the leftover columns are padding around the text, not a slab
floating mid-page. The card shows everything needed to decide: each option is
the plain digit in the icon column, accented on the live row, then its label
and its full description, focused or not. The unnumbered `Next` row takes `→`:

```text
1  Write the spec
   One ticket per deliverable.
2  Write the tickets
   One ticket per slice, no spec.
3  Type something.
```

The pointer is gone because the accented digit is the cursor. Above the list
sits the plain tab line — `Q1 ✓ · Q2 · Submit`, the live tab accented,
wrapping between tabs so every header shows in full (a call takes up to 12
questions) — and below it one dim hint: `enter select · ↑↓ move · n notes · tab next · esc
cancel · Ctrl+] collapse`. Interaction is upstream's, unchanged: arrows
navigate, `Enter` selects, `n` opens notes, `Tab` moves on, `Ctrl+]` collapses,
`Esc` cancels, and a multi-question call keeps its tabs and submit tab. Every
option's preview shows in full, in its own box under its description at the
card's width. The card grows to fit its content and scrolls only when taller
than the terminal, keeping the focused option in view under the question.

It is a fork, not a vendored copy, because Pi 1.7.0 gives an extension no hook
into another extension's dialog: `registerToolRenderer` draws transcript tool
rows, `ui_prompt_start`/`ui_prompt_end` are notification-only, themes carry
colours and no glyphs, and a second registration of an existing tool name loses
to the first. Owning the number column means owning the card.
[earendil-works/pi#12778](https://github.com/earendil-works/pi/issues/12778) asks
upstream for the hook that would retire the fork.

**If `npm:@juicesharp/rpiv-ask-user-question` is installed, remove it first**
(`pi remove npm:@juicesharp/rpiv-ask-user-question`). Pi keeps the first
registration of a tool name and packages load in settings order, so the npm card
wins and Pibbi's layout never shows. `/pibbi doctor` reports it as a twin and
prints the `pi remove` line.

## Wizard

A wizard (`/wizard <goal>`) runs, in the session, steps only you can take, one
at a time. Every card says in at most three sentences what and why, lists at
most four clicks and offers Go / Later; only a Go runs anything, opens a page in
your browser or opens a pane, and only then may the focus move to it. A change
of production or one that cannot be undone says so and shows the command.
While it is open, one line above the todos shows its goal and, once
there is a plan, done steps of all steps not skipped
(`Rotate the Brevo key  2/5`), until it is done or stopped; a long goal is cut
in a narrow terminal. It is back after a reload and a resume. A client that
takes only text lines gets it as text.

What can be done in a browser without you, the agent does in a hidden one, with
[`agent-browser`](https://www.npmjs.com/package/agent-browser). When that needs
your sign-in, a window opens on your Go with a profile of the wizard's own,
closes once it sees the sign you are in, and the agent goes on hidden, after
checking the page, as a seen sign is no proof. The profile is deleted
when the wizard is done or stopped or its session ends; after a crash the next
session removes it. Without the CLI, or where the hidden browser does not work,
you get the step as a card for your own browser.

## Footer

[`@narumitw/pi-starship`](https://www.npmjs.com/package/@narumitw/pi-starship)
is Pi's statusline, and Pibbi ships it: upstream 0.70.5's published tree in
[`vendor/pi-starship/`](vendor/pi-starship/) with three recorded patches (both in
[`THIRD-PARTY.md`](THIRD-PARTY.md)). A machine that installs Pibbi renders a bar
with **no `pi-starship.toml` at all**:

```text
 ✻ Gemini Pro 5.5  🧠 medium  42.1%(128k)         ~/repos/Pibbi  main
```

Left of `$fill`: the provider as one Nerd Font glyph, the model's own
[name](#model-names), the thinking level in a dim brain, and context used as
`percent(window)` — green, then yellow at 60%, then red at 80%. Right: the
directory and the git branch. Anything another extension publishes as a status
prints in between, because the bar's format carries the generic
`$extension_status` slot and names no specific status key. A module with nothing
to say renders nothing.

**If the npm package is installed, remove it first.**

```text
pi remove npm:@narumitw/pi-starship
```

Both copies call `ctx.ui.setFooter()` at session start and both register
`/starship`, which Pi renames to `/starship:1` — the bar becomes whichever copy
got there last. `/pibbi doctor` reports the duplicate from `settings.json`, and
names a pi-starship installed in `~/.pi/agent/extensions/` as a twin.

**Your config is yours, byte for byte.** Pibbi patches the *built-in* config,
which is what renders when `~/.pi/agent/pi-starship.toml` does not exist. A
config you already have keeps working untouched, `/starship` stays its editor,
and Pibbi writes no config of its own. The one command that writes is
[`/pibbi model-names --write`](#model-names), and only when you run it.

**What Pibbi patches** (all re-applied by `scripts/patch-starship.mjs`, all
asserted by `npm test` and the smoke):

- **the model card reads the registry's name**, so a name renders with no alias
  table — an explicit `[model.model_aliases]` entry still wins, and a model with
  no registry name falls back to its id exactly as upstream has it;
- **the built-in config is the bar above** — provider glyphs for `anthropic`,
  `opencode` and `opencode-go`, the model without an icon, and
  the directory/branch pair on the right;
- **a status keeps its extension's colour** — upstream strips the escape codes
  from every status, so the context budget gauge drew yellow and red as plain
  text; the first foreground colour in a status now becomes its style, unless
  `[extension_status.styles]` styles that key;
- **the pull request segment asks [`forge`](#forge)**, so it shows a Gitea
  repository's PR too (not on Windows, where it still runs `gh`).

**Requirement: a [Nerd Font](https://www.nerdfonts.com), Mono** — the same
requirement as the [status icons](#status-icons). Without one the glyphs render
as boxes; `/starship` → **Presets** → **no-nerd-font** is the emoji-and-text
variant, and **minimal** is plain text.

Upstream keeps its reference material in the vendored tree: `README.md` and the
`/starship` menu for presets, profiles and history. A vendored tree is a
snapshot — refreshing it is a deliberate commit, never an update; the recipe is
in [`THIRD-PARTY.md`](THIRD-PARTY.md).

## Model names

`extensions/model-names.ts` is the package's name derivation: one pure
`modelDisplayName({ provider, id, name })`, no I/O, no network, nothing computed
at load. It reads the provider registry's own name first and derives from the
id only when that name is missing or just repeats the id:

| Rule | Before | After |
| --- | --- | --- |
| Parentheticals dropped | `Gemini Flash 4.5 (latest)` | `Gemini Flash 4.5` |
| Context badges dropped | `Gemini Pro 5.5 1M` | `Gemini Pro 5.5` |
| Dated and build tails dropped | `DeepSeek V4.1 Flash 1017` | `DeepSeek V4.1 Flash` |
| One separator style | `MiMo-V2.6-Flash` | `MiMo V2.6 Flash` |
| Version tokens merged | `gemini-pro-5-5` | `Gemini Pro 5.5` |
| Acronyms keep case | `gpt-5.6-luna` | `GPT 5.6 Luna` |
| Brands keep capitals | `minimax-m3` | `MiniMax M3` |
| Everything else Title Case | `hy4-flash` | `Hy4 Flash` |

Nothing is configured per model, so a model released tomorrow is named
correctly. The one override exists for a registry name that is genuinely wrong,
keyed by **provider and id** so it cannot rename another provider's model:

```json
{
  "pibbi": {
    "modelNames": {
      "overrides": { "google/gemini-pro-5-5": "Pro 5.5" }
    }
  }
}
```

`/pibbi model-names` shows what the current model would be called, and which
overrides are in effect.

**The footer Pibbi ships reads that derivation** — that is patch P1, see
[footer](#footer) — so on a Pibbi machine a model is named correctly with no
alias table, no generated file and no command.

The table exists for the other case: stock
[`@narumitw/pi-starship`](https://www.npmjs.com/package/@narumitw/pi-starship),
installed by you rather than by Pibbi, which renders the raw id and looks names
up in its own provider-blind `[model.model_aliases]`. For that install the same
command regenerates the one thing it reads:

```text
/pibbi model-names --write   rewrite ~/.pi/agent/pi-starship.toml's alias table
/pibbi model-names --check   report drift, write nothing
/pibbi model-names --all     with either: every available chat model, not just
                             the current one, the default and scopedModels
```

`--write` merges: the table's body is replaced, every other line of your config
stays as it was, and a config without a table gets one appended under a
`# Generated by /pibbi model-names` marker. It never creates `pi-starship.toml`
(with no statusline there is nothing to name) and it never runs on its own — a
write to your config is something you asked for. The keys are bare ids because
that is all pi-starship looks up, so when two providers serve one id the choice
is ranked, not last-wins: a `provider/id` override, then a real registry name
over one that merely repeats the id, then the provider that sorts first.

**Why the table is not the design:** a provider-blind alias table rots on every
model release, needs hundreds of entries to cover the registry, and cannot let
two providers serving one id disagree. The derivation belongs beside the model
registry, which is what P1 does for the footer Pibbi ships. The command stays
for the stock package, where nothing else can name a model, and `--write`
retires the day upstream renders `runtime.model.name` itself.

## Context-nudge

Long sessions compact at 150k with pi-vcc (`config/pi-vcc-config.json` makes it
pi's compactor). The footer shows the context size the provider last reported
against the compaction point, `Nk/<compaction point>k` (`~Nk` is Pi's estimate,
shown only until the first report after a compaction).

| Context | Footer |
| --- | --- |
| under 100k | dim |
| 100k | yellow |
| 125k | red |

The extension starts the compaction once a run settles, never mid-run.
Pi's own `window − compaction.reserveTokens` point still applies when it is
lower. Headless sessions (subagents, workflows) get neither footer nor this
extension's compaction, only Pi's own. To compact them at 150k too, set
`reserveTokens` 850000 for each 1M model under `compaction.modelOverrides`,
keyed by `provider/modelId`, never globally: on a 200k model the context would
always be past the point.

This extension never nudges the agent to hand off. Handing off is for the move
from planning to implementation: the `auto-handoff` skill does it once
`/to-tickets` has published tickets, kicked off with `/implement-spec` (a lone
ticket too). A long session compacts instead, implementation sessions included.

`/marathon` toggles threshold compaction off for this session, so context runs
to the full window.

**Repo handoff doc path.** The handoff doc goes to temp unless the repo's
`.pi/settings.json` says otherwise:

```json
{
  "pibbi": {
    "handoff": {
      "path": "docs/wip/<branch>/RESUME.md",
      "kickoff": "Read <doc> and continue the work it describes."
    }
  }
}
```

| Key | Meaning |
| --- | --- |
| `pibbi.handoff.path` | Repo-relative doc path. `<branch>` is the current branch with `/` → `-`. On the default branch the file name also gets the end of the session ID. |
| `pibbi.handoff.kickoff` | Optional first message of the new session. `<doc>` is the doc's absolute path; the focus is appended. Default: "Read the handoff document at `<doc>` and continue the work it describes." |

With `path` set, `handoff_session` copies the doc there (when written
elsewhere), commits it on the branch, and starts the new session from it. A
note already there with uncommitted content that differs is committed first;
if that commit fails, nothing is overwritten and no handoff is queued.

On the default branch (`origin/HEAD`, else `main` or `master`) sessions share
one checkout, so each has a file of its own: the configured name plus the last
8 characters of the session ID (`docs/wip/main/RESUME-<id>.md`). A note at the
plain path is neither read as the session's own, overwritten nor deleted. The
doc is left untracked, and the kickoff tells the new session to move it to the
configured path on its worktree's branch, merging it into a note already there. A detached HEAD with `<branch>` in the path, or a
non-git directory, falls back to the temp doc.

## Copy-last

`/copy-last` (or `ctrl+shift+y`) puts the assistant's last text reply on the
clipboard; `/edit-last` (or `ctrl+shift+e`) opens it in Pi's popup editor and
copies what you save with `ctrl+s`. The reply is captured when it arrives, so
neither costs a model call and neither re-runs anything — the last answer stays
copyable after a compaction or after the transcript scrolls away.

| Trigger | What it does |
| --- | --- |
| `/copy-last`, `ctrl+shift+y` | Copy the last assistant reply. |
| `/edit-last`, `ctrl+shift+e` | Open it in the popup editor; saving replaces the stored copy and copies the edited text. Cancelling copies nothing. |

**Requirement: one clipboard tool for your session**, picked automatically —
nothing to configure:

| Session | Tool |
| --- | --- |
| Wayland | `wl-copy` |
| X11 | `xclip` |
| macOS | `pbcopy` (built in) |
| WSL | `clip.exe` (built in) |
| Termux | `termux-clipboard-set` |

On Linux install the one your session uses, e.g. `apt install wl-clipboard` or
`xclip`; Pibbi never installs it for you (`/pibbi doctor` covers language-server
deps only). With none of them present the command says which tools it looked
for instead of failing silently. The clipboard tool is spawned detached and
left running — that is how it keeps owning the selection for your next paste —
so Pi exits without waiting for it.

## Account

`/account` switches the Claude account Claude Code runs as. Each `~/.claude-pi-<name>`
directory is one login and `~/.claude-pi` is a symlink to the one in use (the layout
`pi-claude-profile` manages); with the claude-bridge pointed at that link, a
switch changes the account for the whole session.

| Trigger | What it does |
| --- | --- |
| `/account` | Pick a profile from a list showing each name and email; the active one is starred. |
| `/account <name>` | Switch to that profile; a unique prefix works (`naia` for `naia@jobbi.no`). An unknown name lists the valid ones. |

A switch repoints the link atomically, then reloads Pi (as `/reload` does) so the new
account takes effect now. Tokens are never read: only the email in each profile's
`.claude.json`.

**Auto-swap near the usage limit.** List the accounts to swap between in
`~/.pi/agent/settings.json`; without the setting it is off:

```json
{ "pibbi": { "accountSwap": { "accounts": ["me@work.no", "bot@work.no"], "atPercent": 98 } } }
```

Every minute, a session on the claude-bridge checks the active account. At `atPercent`
(default 98) of its 5-hour or 7-day limit, it switches to the next listed account with room
left. If none has room, it stays. Accounts not listed are never left or picked. Usage comes
from the cache files the claude-bridge footer keeps in `~/.pi/agent/tmp/`, refreshed about
every 5 minutes, so heavy use can still reach the limit first.

An auto-swap does not reload Pi. A running turn finishes on the old account and each
session's next turn uses the new one, with its full history. A session that hit the limit, before
or after the switch, continues within a minute instead of waiting for the reset. This holds for
sessions started or reloaded with this version: an older one that is mid-turn at a switch can lose
part of its history.

## Sessions

`/sessions` is a resume picker for the main sessions of the current folder.
Subagent sessions (a parent session plus a `<type>#<8 hex>` name) are left out;
handoff and fork sessions stay. Rows are newest first, each with a title and
the time since the session was last active; enter switches to the session,
esc closes the list.

The title is the session's name. An unnamed session, or one named "main" or
`<type>#<id>`, shows its first message instead, with whitespace collapsed and
known boilerplate trimmed: a skill prompt shows as `/<skill> <context>`, a
handoff or `RESUME.md` kick-off as its focus.

Pi's own `/resume` stays as it is: pi matches it before extension commands, so
Pibbi cannot take that name.

### Session temp folders

Each session has a temp folder of its own on disk, `~/.cache/pibbi/tmp/<name>`
(under `$XDG_CACHE_HOME` when set), readable by its user alone, as its `TMPDIR`:
its commands, its subagents and the verify gate's check make their temporary
files there instead of in `/tmp`, which is often memory. A resumed session gets
its earlier folder back.
With `pibbi.tmpClean` set to `true` (off by default),
[`tingfinn tmp-clean`](tingfinn/README.md#cleaning-tmp) removes the folder a day
after its session ended, and old leftovers in `/tmp`; an open board then starts
it when `/tmp` is 80% full, and Pibbi installs no timer for it. Tool caches (Node's
compile cache, jiti, Nx's native files) are shared by all sessions under
`~/.cache/pibbi/shared/`. A `TMPDIR` you set yourself is kept. Handoff documents
are found in every session's folder and in `/tmp`. The paths, the record of who
owns a folder and what still lands
in `/tmp` are in [docs/session-temp-folders.md](docs/session-temp-folders.md).

### Task names

The interactive session names itself after its task. Each prompt you type asks
the session's model, in the background and at minimal reasoning, whether it
starts a new task; when it does, the session name becomes a short task name,
starting with the issue number when the prompt gives one. A `/name` you set
yourself wins and stops auto-naming for that session, also after a restart.
A name another extension sets (a project naming sessions after their git
branch, say) is not a `/name`: auto-naming carries on and herdr keeps its
labels. Whenever the name changes to a task name or a `/name` inside herdr,
this pane and its tab take the name as their label.

While the session is linked to an issue ([Issue mark](#issue-mark)), the pane and tab label
is `#<issue>` and at most two words of the name.

Subagents, workflows and `pi -p` runs are left alone.

### Issue mark

Starting `/implement` or `/implement-spec` on an issue links the session to it,
on GitHub and on Gitea:

- The issue gets the label `on:<machine>`; the label is created when the repo
  lacks it.
- On GitHub the issue is added to the repo's board (its first open project) if
  it is not on it, and its Status set to `In Progress` or `Doing`, whichever the
  board has. Gitea boards are not covered by `forge`: no Status there. No field
  is ever created, and Priority is neither read nor set.
- The herdr tab is named after the issue.

It counts however the skill is started: `/implement 123`, `/skill:implement #123`,
a kickoff message, or the skill already expanded. The first issue the arguments
name wins, as `#123` or an issue's URL (another repo's URL marks that repo's
issue), or as a plain `123` that comes first or after "issue", "spec" or
"ticket". Arguments that name none give one notice; a message that only
mentions the skills does nothing. The prompt reaches the agent unchanged.

Starting one on another issue moves the link. You are warned when the issue
already carries another machine's label, or another session on this machine has
it; a closed or unknown number is not marked.

Closing the session removes the label, but not while another session on this
machine has the issue; Status stays. A label a crash left is removed when the
next session starts on that machine. A resumed session takes its issue again.
Only the interactive session writes: subagents and `pi -p` runs do not. All
forge calls run in the background, and an unreachable forge costs one warning
line.

**The machine's name** is `pibbi.machines` in the agent's `settings.json`, keyed
by hostname, so one settings file can serve every machine:

```json
{ "pibbi": { "machines": { "desktop-jobbi": "desktop", "omarchy": "laptop" } } }
```

A host it does not name uses its hostname up to the first dot, in lower case.

**For tools that match a herdr tab to an issue:** a linked session's tab (and
pane) label is `#<issue>`, alone or followed by a space and at most two words:
`^#(\d+)( |$)`. The local record of each link is
`${XDG_STATE_HOME:-~/.local/state}/pibbi/issue-mark/<pid>-<repo, _ for />-<issue>.json`
with `pid`, `started` (the process's start time), `host`, `repo`, `issue`,
`label`, and `released` once only the removal of the label is left.

### herr-nilsson's board comes back by itself

When a session starts in a pane that claimed a `herr-nilsson-<repo>` inbox, as
after a reboot, `extensions/herr-nilsson-board.ts` runs `board-up.sh`, which
starts [tingfinn](tingfinn/README.md) beside him if it is not running, and with
it the merge train and the dispatcher. A failure comes to his inbox in one line.
Headless sessions are left alone.

### Quiet hours

tingfinn pings you, through herdr, about what waits on you. To have no ping at
night, set the hours in `~/.pi/agent/settings.json`:

```json
{ "pibbi": { "quietHours": "23:00-08:00" } }
```

The board holds its pings, popup and sound, between those two local times, and
sends one for all that still waits when they end; cards open as ever. Only an item
herr-nilsson marked as a production incident pings meanwhile. Without the
setting nothing is held. See [Pings](tingfinn/README.md#pings).

### One herr-nilsson per repo

`skills/pibbi/herr-nilsson/peers.sh take <owner/name>` records that the
herr-nilsson asking has a repo, and `drop` gives it up; `list [--json]` shows
every other live herr-nilsson with its machine, pane, inbox and repos. Each keeps
its list in `~/.pi/agent/herr-nilsson/<its agent name>.repos` on its own machine.
`take` checks this machine and every enabled `herdr machine list` one (another
machine's file is read over `ssh`) and exits 3, naming the holder, when a live
one has the repo or runs under the same name. A live herr-nilsson always holds
the repo its name carries; one that is not live holds nothing. An unreachable
machine is warned about and skipped, and two `take`s at the same moment are not
guarded against.

At start a herr-nilsson records its peers in its ledger and runs `peers.sh hello`,
which mails each one once that it exists. It mails a peer only what changes that
peer's work. `peers.sh wizards` lists the sessions on this machine with a wizard
open (exit 3 if any): the rollout holds while there is one, and a herr-nilsson
runs it before updating Pibbi by hand.

### herr-nilsson never blocks

In a pane that claimed a `herr-nilsson-<repo>` inbox,
`extensions/herr-nilsson-guard.ts` refuses question cards, waiting on a subagent
and `edit`/`write` outside `~/.pi/agent/herr-nilsson/`, and stops a bash command
after 30 seconds, whatever timeout it asked for. He only orchestrates: long
steps run in the background and mail him, other work goes to a subagent or a new
session. After an `edit` or `write` of his ledger or standing orders, the result
says what `pages.sh check` finds wrong with them, a merge order or hold without a
reason among it. Other panes and his subagents
are untouched; files a bash command writes are not checked.

In any session inside a herdr pane, mailbox or not, its subagents too, the same
extension refuses a bash command that moves the user's focus (`herdr … focus`,
`--focus`); text that only mentions it passes, as far as the command tells.

### Session inboxes

`herdr agent prompt` types a message into the target pane's input field, so a
message reaching `/herr-nilsson` while you write in its pane would be sent with
your half-written text. Instead any herdr agent session can claim an inbox
under its agent name (`skills/pibbi/herr-nilsson/mail.sh claim <name>`):
herr-nilsson, an implementation session, an adopted session. Code (the merge
train, tingfinn) and other sessions send to it with `mail.sh send`, which gives
each question (`decide:`, `stuck:`, `waiting:`, `ask the user:`) and instruction
an id the answer names (`q17`, `i12`), sends from herr-nilsson to a session only
fixed kinds, takes a question back on `withdraw q<n>: <reason>` (from whoever asked it or passed it on only; removed from unread mail,
later answers refused) and an instruction back on `withdraw i<n>: <reason>`
(from its sender only; removed from unread mail, resending it refused), and refuses an instruction without its reason; a
`decide:`, `stuck:` or `waiting:` from a session with unread mail is not sent,
and it is told how to read that mail first
(`skills/pibbi/herr-nilsson/mail.md`, Ids and kinds). Inside herdr,
the `nilsson-inbox` extension checks every second for mail addressed to this
pane and hands it to the session as one message once the session is idle. Until
then it waits in the mailbox (but for urgent mail, added to a tool result, and a
`withdraw` for the open question card carrying its id, which closes at once with who
and why; a wizard carrying the withdrawn id runs nothing more until its redrafted plan
is approved or carries a new question id; a `withdraw all`, which only code sends,
closes every card and holds the open wizard), so it never lands in your editor: pi puts what it
has queued there when you interrupt a run or press the dequeue key. Mail leaves
the mailbox only once the session has received it, so one pi refuses, or one in
flight when the session closes, is delivered later or by the next session. The
messages of `/wizard` and of a bare `/name` skill command typed while pi is busy
are held the same way. A sender whose
target has no inbox falls back to `herdr agent prompt`.

`mail.sh send` reaches other machines too: a name that is no live agent here and
is one on an enabled `herdr machine list` machine gets the mail there, from that
machine's installed `mail.sh` over `ssh`. A name with a mailbox here keeps its
mail here, since session names repeat across machines; only a `herr-nilsson-*`
name, unique among them, is delivered past a mailbox left here. A mailbox whose
pane is gone is dead and counts as none: the mail goes to the live session of
that name, here or there, and `send` exits 6 when there is none. A session's mail
that passed a dead mailbox ends with a line saying where it went. A restarting
session's mailbox, `ci-*` boxes, and any mailbox while herdr cannot be asked keep
their mail. An unreachable machine is skipped; a remote send that fails exits
non-zero and says so.

No model turn polls: an idle pane is woken only by mail and by the reminder
after a compaction.
After a compaction, a herr-nilsson pane gets a reminder with its mail to
re-read its skill, the standing orders and the ledger, and an implementation
session reporting to it gets a shorter one (below); other sessions get none.
The skill, the orders and the ledger each fit in one read. The skill is a short
core that says when to read each of the parts beside it. The ledger and the
orders are at most 8 KB each, a rule at most 500 bytes, and a temporary rule
ends in `(until YYYY-MM-DD)` or `(until YYYY-MM-DD, or <event>)`.
`skills/pibbi/herr-nilsson/pages.sh check
<board base>` reports what breaks a limit and each rule past its end date
(`<board base>` is `~/.pi/agent/herr-nilsson/<owner_repo>`); it runs after each
edit of either file and with the reminder. `pages.sh put <board base>
ledger|orders <draft>` replaces one with a shorter text, moving every line it
drops to an archive beside it first (`<owner_repo>.archive.md`,
`<owner_repo>.orders.archive.md`), which is searched, never read whole.
herr-nilsson's rules and pauses live in a standing orders file
(`~/.pi/agent/herr-nilsson/<owner_repo>.orders.md`) that the dispatcher holds
on (`- pause:`), so a pause needs no mail. The dispatcher starts work straight from GitHub, in the calculated order,
while this machine has free slots, but no spec and no standalone ticket before
you have approved that one (`dispatch.sh --list` shows what waits for a yes,
`--approve <n>…` records it, `--withdraw <n>…` takes it back, `--finish <n>` ends
one done without a PR; the retro approves its own small and urgent fixes, see
Retro notes). When there is room for a new spec and nothing approved is
ready, the session of the best unapproved one opens and asks you in one card,
with what it does, estimates, what it may collide with and alternatives; it
builds only after your yes, and you pick the alternatives there too
(`dispatch.sh --propose` asks for a proposal). A dead session with approved, unfinished work is restarted
without a new yes. `- hold-spec: #<n> <why>` there holds that one. An
issue's Priority, for the dispatcher and the daily Priority card, is its issue
field `Priority`, else the `Priority` field of its item on the repo's project
board, so a user-owned repo, which has no issue fields, works too. The
dispatcher tells each session it starts or restarts to read it first.
`skills/pibbi/herr-nilsson/ci-watch.sh <pr>` waits for the checks of the PR's
current head in the background (green only once every check and run on it has
finished, red as soon as a check fails, and when one was cancelled and no later
run of its workflow passed; a failed forge call, or checks still unsettled after
30 minutes, reads as unknown, not red) and mails the pane that started it
`ci #<pr>: green`, `ci #<pr>: red …` or `ci #<pr>: unknown …`; a session this extension does not wake
(a subagent, another harness) starts it with `HERDR_PANE_ID` unset and checks in
with `ci-watch.sh --wait <pr>` in calls of at most 5 minutes (exit 3: no result
for the current head yet; a line on stderr says why a result it found does not
count).

A compacting session is not idle, so mail waits for the compaction too. A
compaction may also drop the long skill or prompt text a session started from:
after each one, a herr-nilsson pane is told to re-read its skill, the standing
orders and the repo's ledger before it continues. An implementation session
reporting to herr-nilsson (its branch holds a kickoff saying `started by the
dispatcher for herr-nilsson-<repo>` or `started by herr-nilsson-<repo>`) is told
once to re-read the skill or prompt its kickoff names, its standing orders and
its worktree's `RESUME.md`. A reminder not yet received survives a restart: a
session starting with no reminder received since its last compaction sets it
again.
No session is told to hand off at a context size.

### Starting a session

`skills/pibbi/herr-nilsson/start.sh <name> <workspace> <tab label> <prompt> [dir]`
is the one way the dispatcher and herr-nilsson start a session: a tab that never
takes the focus, the pi agent in it, its first prompt. It exits 0 only once a turn
has begun and the agent has the name. It retries the failed step once, never sends
a prompt that may have run a second time, and closes its tab after a failure only
when no turn can have begun. It refuses a name herdr already has or one being
restarted.

The dispatcher counts a session with an unexpired
`~/.local/state/pibbi/restarting/<name>.json` mark as alive, so it starts no
double while a session restarts.

### Restarting a session

`skills/pibbi/herr-nilsson/restart.sh <name|pane>` quits pi in a herdr pane and
starts it again on the installed Pibbi: same conversation, name, inbox, pane,
directory and start flags (a start prompt is not run again), without moving the
focus. It refuses a session that is working or blocked, has no session file, is
outside herdr, is the caller's own, or is already being restarted, and succeeds
only when the agent is back and on the installed version; otherwise it names what
is missing and prints how to resume by hand. An installed Pibbi too old to
publish [session state](#session-state) is only mentioned. Mail sent meanwhile
waits in the inbox. Right before pi quits, the `restart-quit` extension asks for
every reason the session state knows against a restart, and refuses with all of
them. A session on older code does not answer: `--old-code` presses Ctrl+D
instead, which checks nothing but the herdr status and can miss a turn starting
at that moment. While the command works,
`~/.local/state/pibbi/restarting/<name>.json` marks the session.

`restart.sh --drain <name|pane>` restarts a busy session. It writes
`~/.local/state/pibbi/drain/<name>.json`, and the session then refuses new
subagents and workflows, telling the model to end its turn; running subagents
finish, with any of their own. The command waits until the session publishes that
it is safe (an open question or wizard waits for you) and restarts it. A session
that was in a turn, had subagents running or was refused one then carries on by
itself; an idle one stays idle. `--wait <seconds>` limits the wait (default
3600). The wait limit, an interrupt and `restart.sh --drain-off <name|pane>`
call the drain off, and the mark of a crashed command expires.

Exit code 4 means pi was asked to quit and is not back. `restart.sh --retry
<name>` then starts it again on the same conversation and flags, from
`~/.local/state/pibbi/failed/<name>.json`; that file is not written for a session
started with `--api-key`.

### Rolling updates

```json
{ "pibbi": { "rollout": true } }
```

Off by default, read at each look.

With it on, every interactive session looks for a new green `main` of the
installed Pibbi every 5 minutes; a lock and a stamp file let one look per
machine through, and `skills/pibbi/herr-nilsson/rollout.sh` runs the rollout as
a process of its own. Green means the `smoke` run on `main` for that exact commit
succeeded (read with `gh`). It updates Pibbi alone (`pi update --extension`),
waits for CI again if `main` moved meanwhile, and restarts sessions that publish
old code. While any session on the machine, yours too, has a wizard open
(`peers.sh wizards`), it neither updates nor restarts: it looks again next time. Sessions an earlier rollout quit and did not get back are
started again before anything else, at most twice. Agent sessions (with a claimed inbox) come
first. First one alone: a session that failed last time, else one that is safe with no mail waiting (none
may be so for 10 minutes before a busy one is drained); when it is back, the
others drain at once but quit one at a time, each when the one before is back.
Once those restarts have ended with no failure,
herr-nilsson is restarted the same way (name, inbox and conversation kept), then
tingfinn (`restart-board.sh`: built first, run again with the same arguments in
the same pane once the merge train and the dispatcher end their round). A
tingfinn too old to be asked is only reported in the log: restart it by hand
once.

Your own sessions (no inbox) follow once a first session is confirmed back, one
at a time: only when safe, idle for 10 minutes and not in the focused pane. They
are never drained and get no prompt after the restart. One that is not ready
holds nothing back and is tried again while the others drain, and at the next
look, without a new update.
With no agent session on old code, one of them is the first, before herr-nilsson
and tingfinn. A session outside herdr only shows its notice to restart. pi
sessions that publish no state are only listed. One started with `--api-key` is
left alone. A key given only in the environment (`SOME_API_KEY=… pi`) is not seen
and is lost in the restart: restart such a session yourself.

A session that refuses, is quit by you or does not become safe within an hour waits for the next
look. One that is quit and does not come back stops the rollout: the drains are
called off, herr-nilsson's inbox gets one message, tingfinn pings you once (after [quiet hours](#quiet-hours)), and
that commit is not tried again. A tingfinn that does not build counts as that;
one that holds the restart back (unsent text) is tried at the next look. With no
running herr-nilsson on the machine, the message goes over `ssh` to one on a
`herdr machine list` machine; when none is reached, or no tingfinn runs here to ping you, each live session shows it
once, and with no tingfinn running you also get a desktop notification
(`notify-send`). No herr-nilsson, tingfinn or dispatcher is needed.
`~/.local/state/pibbi/rollout.json` holds the state, `rollout.log` beside it
what happened.

### Pruning sessions and memory debris

`/pibbi prune` lists what it would delete or merge under the agent dir and
touches nothing; `/pibbi prune --apply` executes exactly that list:

- session dirs whose folder no longer exists and whose newest session is 14+
  days old (deleted worktrees);
- child sessions (a parent session in the header: subagent, batch, handoff,
  fork) older than 30 days, and root sessions older than 90 days, by last
  activity;
- pi-hermes-memory recovery snapshots (`.<file>.recovery-*`, `.<file>.retired-*`)
  older than a day;
- exact-duplicate entries in `failures.md` (equal apart from the metadata
  comment), merged into the first. A file that changed since the dry run is
  skipped.

Sessions in an existing git worktree (main checkout or linked worktree, or a
folder inside one) and the current session are never planned. Every planned
deletion is listed by path, grouped by rule. Run it from a scheduler with `--apply`
once you trust the dry run.

### Usage stats

Pibbi appends one line per usage event to `pibbi-stats.jsonl` in the agent
dir: timestamp, session id, event kind and name, never sent anywhere, and no
content except verify-gate findings and tool-error details (below). Kinds: tool calls and tool errors by tool name, skill loads (a
`SKILL.md` read or `/skill:<name>`), slash commands, compactions, handoffs that proceeded,
verify-gate verdicts, `task_done` outcomes (a verdict, `no diff`, or `gate off`), and the
edit/write calls each finished subagent made (`subagent_writes`, with a count),
and each firing of a guard or nudge (`guard`, with its name): an extension blocked
or rewrote a tool call or its result, or added a message or text for the model.
A failed write is dropped; recording never blocks a tool call.

Two exceptions to "no content". A `tool_error` line carries `detail`, the
first 100 characters of the failing call's command (else its first string
input, such as a path, else the input as JSON; `***` when that input's name ends
in token, password, secret or key, any case, as the name itself is not logged),
and `error`, the last 100
characters of its result, where the reason usually is, so `/retro note`'s friction
summary can name a command that failed three or more times, and why. A command's
leading environment prefix (`export X=…;`, `env X=…`, `X=… cmd`) is left out of
`detail`; it stays when it cannot be parsed safely (such as a `$(…)` value) and
when it is a shell variable set on its own (`d=/tmp; …`). Common secret
shapes in both are masked with `***` before the cut and the removal, with the same list as Clibbi:
the value after a JSON or YAML key ending in `token`, `password`, `secret` or
`key` (any case, so `api_key`, `accessToken`, `client_secret`; quoted or bare, a
quoted value whole, after a bare key only when a space follows the colon; of a
YAML block value every indented line, of an unquoted value the first word);
`Bearer <x>`; the value after `…TOKEN=`, `…PASSWORD=`,
`…SECRET=` or `…KEY=` (any case); `-p<x>` and `--password <x>`, a quoted value
whole; strings starting `ghp_`, `gho_`, `ghs_`, `github_pat_`, `sk-` or `xox`;
and the password in `user:pass@` URLs. Email addresses are masked as
`<address>`. And every verify-gate round whose reviewers
found problems adds a `findings` line named after the repo (the origin
remote's name, else the main worktree's folder) that lists each finding's
reviewer and short text (the reviewer's `<file>:<line> — <short text>` line,
at most 20 per line, each cut to 200 characters). `/retro flush` reads the
lines since its last flush, groups findings that repeat across gate runs, and
proposes a check (lint rule, test or script) for each repeat instead of a new
prose rule. `/skill:retro` alone skips that step.

`/pibbi stats [days]` reads only that file and prints, for the last 60 days
by default: zero-use skills, tools and commands (against what this session
has loaded), every skill, tool and command's last-used date (over the whole
file, never-used and oldest first), the top tool errors, gate verdict and
`task_done` outcome counts in total and per session (the outcome proxy), how
often each guard and nudge fired, and
the sessions where general-purpose subagents made more than 3 writes ("main
writes, subagents read" breached). It only reports: it never deletes, hides
or rewrites anything.

## Setup report

`scripts/setup-report.ts` prints where the time of agent work goes, what each
check catches and what each [part](#parts-of-the-setup) of the setup costs, for the last seven days beside the seven before (in brackets). It
counts from logs already on the machine, calls no model, and changes nothing.

```bash
node --experimental-strip-types <pibbi>/scripts/setup-report.ts [--json] [--sort cost|use] [--days <n>] [--repo <name|owner/name>]...
```

The automatic retro (Retro notes, below), once it has run here, is a part too,
`retro:automatic`, with its model runs, their hours, tokens and last use, whatever
`--repo` says.

`--days <n>` compares the last `n` days with the `n` before in place of the week. `--json` prints every number as `{current, previous}`, with every check (the text
lists the 30 with the most hours this week). Without `--repo` it covers every repo
with session logs.

**Sources.** Pi's session logs under the agent dir, subagents' included; the
[usage statistics](#usage-stats); `heavy`'s job logs (`runs.jsonl`, and `jobs.log`
for older jobs, in `$XDG_STATE_HOME/heavy`, default `~/.local/state/heavy`); and, through `forge api`
(REST only), the merged pull requests and finished CI runs of each repo whose
`origin` is on GitHub. A torn or unknown line is left out. A number whose source
has nothing for the week is `n/a` (`null`), never 0, and a note says when a log
begins too late to cover both weeks. When GitHub cannot be read, only the pull
request and CI numbers are left out, and the report says so.

**Repos.** A session belongs to the repo of the directory it started in, a heavy
job to the repo `heavy` logged. A removed worktree is named by its folder name up
to the first `.` (`<repo>.<branch>`), an estimate.

**Time** is given summed over all sessions, and with overlaps counted once
("overlaps once"):

| Category | Counted as |
| --- | --- |
| model | each model request, from its start until its answer was logged |
| tests and checks | a `bash` call that runs a check (below), less its wait in the `heavy` line; and a heavy job that runs a check outside any call and the gate (a background run) |
| gate | each `verify_gate` call; and, an estimate, the gate at a turn's end, from the last thing the session logged to its verdict |
| waiting for CI | `gh run watch`, `gh pr checks --watch` (or the same through `forge`), `ci-watch.sh --wait`, `ci-green.sh`, or a loop or `sleep` with a `gh` or `forge` command that asks for check runs |
| merge train | a call that runs `merge-train.sh`, or waits in a loop for `gh` or `forge` to report a pull request merged. The train itself runs in the background, so a session that ends its turn to wait is not counted |
| heavy queue | the `waited` time of every heavy job |
| other commands | every other `bash` call, waits for one's own background jobs included |
| questions to the user | `ask_user_question` and `wizard_run` calls, from asked to answered |

Time in other tools (reading, editing, waiting for a subagent) is in none; a
subagent's own time is counted from its log.

**Checks.** A check is recognised by the program a command runs, not by text it
only mentions: `bun|npm|pnpm|yarn` scripts starting `test`, `check`, `lint`,
`typecheck`, `type-check`, `build`, `smoke`, `format`, `e2e` or `verify`;
`node --test` and `node` scripts named `*check*`, `*smoke*`, `*coverage*` or
`*verified*`; `go test|vet|build`, `dotnet test|build`,
`cargo test|build|clippy|check`, such `make` targets, `vitest`, `jest`, `pytest`,
`eslint`, `tsc`, `svelte-check`, `biome`, `ruff`, `mypy`, `shellcheck`,
`playwright test` and `prettier --check`. A script that queues its own jobs in
`heavy` under another name counts as the checks those jobs run. Besides them:
`gate`, one run per gate verdict, and `CI <workflow>`, the finished
`pull_request` workflow runs on GitHub (cancelled and skipped ones left out).

- **runs**, **hours**: a call that runs several checks shares its time between
  them evenly (an estimate).
- **failures**: a heavy job's exit code where the run had one, else the call's,
  given to the last check it ran (an estimate; a pipe after a check outside
  `heavy` hides its failure). For the gate, `problems found`.
- **repeats after a pass**: runs of the same command in the same directory (the
  gate: in the same session; CI: the same workflow on the same branch) after one
  that passed, in the same week.
- **caught by repeats**: those repeats that failed.
- **Reviewer findings** are counted per reviewer from the statistics' `findings`
  lines, which keep at most 20 per gate round.

**Pull requests**: how many were merged in the week, and the median hours from
opened to merged.

### Parts of the setup

Every tool, skill, rule, guard, prompt, agent type, extension, setting and MD
file, with its size, the sessions that had it, the tokens it sent (cached and
new apart), its uses and when it was last used. The text shows the most
expensive unused parts first, then the parts sorted by cost (a cached token
counted as a tenth of a new one) or, with `--sort use`, by use; `--json` has all.
"Last used" comes from all session logs on the machine.

Unlike [`/pibbi stats`](#usage-stats), which counts main sessions only, the
report counts subagents' sessions too.

| Part | A use is |
| --- | --- |
| tool | a call |
| skill | its file read, its command run, or a script of it run |
| prompt, agent type | a start |
| MD file | read, or loaded into context by the harness |
| guard | that it fired |
| extension | a use of one of its tools, commands or guards |

A part whose use leaves no trace is `not measured`, never unused: prompt sections
(the rules), a guard with no record of firing, and an extension that acts through
events alone. MD files are those tracked by git in the repos the report covers,
and the global `AGENTS.md` files. A settings value is printed only when it cannot
be a secret (flags, numbers and a few choices such as the theme), beside its
default and whether any code reads it.

Tokens are estimated as one per four characters of what was logged. The report
shows that estimate beside the input the provider reported, and the gap: the
logs do not hold what a bridge or provider adds to a request.

## Verify gate

When the agent calls `task_done` and the task left a diff (uncommitted work or
commits made during the task; lockfiles and what pi writes under `.pi/` at
runtime, such as `.pi/subagent-schedules/`, do not count; the rest of `.pi/` does),
the gate runs one of the repo's [two checks](#full-and-targeted-check) on it. No
diff: skipped silently. The default
branch's commits pulled, merged or fast-forwarded in do not count as the task's
work; any other branch landed there does (a ticket on its spec branch), since
nothing says it was reviewed. A diff git cannot read is not skipped: the round
is not verified. Reviewers run
when the ticket or spec is done, on `verify_gate` (ship) or `/verify`, and again
on the fixes made after that; never on `task_done`.

### Full and targeted check

A repo has a **full check** (`check`: what must pass before a PR opens) and may
name a **targeted check** (`targetedCheck`: a shorter command for a piece of the
work, such as types, lint and the tests tied to the changed files). Without a
targeted check, every round runs the full check first, then the reviewers. With
one (and a full check: it does nothing alone), the full check comes last, except
on a [strict branch](#strict-group):

- **`verify_gate`**: the targeted check, then the reviewers, then, in the same
  call, the full check, but only when the round would pass: no finding open, no
  verdict missing, nothing else unverified. A round with findings ends before
  it; a call that dismisses them unchanged goes on to it. A targeted pass alone
  says "go ahead and push" only on an [open PR](#on-an-open-pr). A fix after a
  failed full check gets a targeted check and a review of the fix before the
  full check runs again. A working tree changed after the snapshot the reviewers
  read (while they ran, or rewritten by the targeted check) is `NOT VERIFIED`,
  with no full check; the next call reviews the change.
- **`task_done`**: the targeted check. On a strict branch, and on the default
  branch or a detached HEAD, where no ship follows, the full check.
- **`/verify`**: the full check, every time, then the reviewers.

The targeted check gets as `"$@"` the code files that still exist and changed
since the branch's last recorded full pass, or since its fork point when there
is none; what the default branch brought in is left out. After only deletions, or
only a merge of the default branch, it gets none; after only docs it does not
run. The gate does not run it again on a state it has already passed on in the
same session.

A full pass is recorded per branch (the working-tree snapshot it passed on) in a
`pibbi-full-pass` file in the worktree's git dir, so it outlives the session; a
missing or unreadable record counts as no pass, and the default branch and a
detached HEAD get none. Where a targeted check is named, `task_done` and
`verify_gate` run no check on exactly that state again. A full check that fails
on a state that had passed (not a timeout or a full temp directory) drops the
record. When the working tree changes while the full check waits or runs, no pass
is recorded and the round is not verified.

The report names each check that ran (`Targeted check pass · Full check pass`),
why the full one ran or was not run again, and why it was held back (`Full check
not run: …`). Without a targeted check it says `Checks`.

Set `targetedCheck` only where CI runs the full check on every PR.

### CI's result for HEAD

A repo can name the CI check runs that together are its full check
(`ciChecks`). Then, right before `verify_gate` would run a check, targeted or
full, it asks CI about the pushed commit, and a green answer counts as that check
passed: nothing runs locally. **Name `ciChecks` only where those runs cover the
targeted check too.** In place of the targeted check, the round goes straight to
the reviewers, no full pass is recorded, and the report says `Targeted check pass
(CI passed the full check on this commit, abc1234)`; before the full check CI is
asked again. In place of the full check, the pass is recorded, prove it works
follows as after a local pass, and the report says `Full check pass (CI passed it
on this commit, abc1234)`. CI counts only when all of this holds:

- nothing is uncommitted: the working tree is HEAD's;
- the branch changes no file under `.github/workflows/` since its fork point, so
  it cannot weaken its own check;
- for every name, `gh api` (`commits/<HEAD>/check-runs?check_name=…`) lists at
  least one run, all of its runs are in the answer (100 at most), and each is
  completed with `success` on HEAD.

Anything else (no answer, red, still running, skipped, cancelled, missing) runs
the check locally. A PR, draft or not, does not matter. A full check left to CI
on an open PR (below) is left there first, without this lookup. A check the gate
does not run again anyway (passed on this state, or only docs changed) is not
asked about. `task_done` and `/verify` never ask. On Gitea, `forge api` does not cover check runs, so the
check runs locally there.

### On an open PR

Once a branch has a recorded full pass and an open PR that is not a draft, a fix
needs only the targeted check and a review of the fix: `verify_gate` then says
"go ahead and push" and reports `Full check not run: left to CI on the open PR
#<n>`. Findings, a missing verdict and everything else that fails closed still
hold the go ahead back. A [strict branch](#strict-group) is never left to CI,
also not in the round whose reviewer makes it strict, and neither is a repo with
an invalid `strictPaths`. [Green CI on HEAD](#cis-result-for-head) still counts
for them.

The gate asks for the PR over REST (`gh api`, `pulls?head=<owner>:<branch>`)
after the reviewers, right where the full check would run. The full check is due
(run, or taken from [CI's result](#cis-result-for-head)) when there is no PR, any such PR is a draft, only a fork has a branch of that
name, or `gh` fails, takes more than 30 seconds or answers unclearly. It is also
due while the branch's last full check or prove-it-works stage did not pass
(kept per branch in `pibbi-full-owed`, beside the full pass), since CI must not
be handed a known failure and does not run the proof.

### Strict group

A branch that touches production, databases, login and access, secrets or the
deletion of data gets the full check in every round: `verify_gate` runs it before
the reviewers, on the first review and after every fix, and `task_done` runs it
too. A full pass on the same state is not repeated. The whole branch counts, and
once it is strict it stays so, also after the path that made it strict is gone.
It is strict once any of these holds:

- a changed path (a renamed file's old name too) is a built-in strict path:
  migrations, CI config, infrastructure and deploy, auth and secrets. These are
  the [merge train](skills/pibbi/merge-train/SKILL.md)'s risky paths without
  package manifests and lockfiles. Docs do not count, agent prompts do;
- a changed path matches the repo's `strictPaths`;
- a reviewer says so. Each ends its report with `STRICT: yes` or `STRICT: no`;
  any `yes`, or a missing or unclear line, counts;
- the changed paths cannot be read.

The report says `Strict branch: …` and why. The mark is kept per branch in a
`pibbi-strict` file in the worktree's git dir, so it outlives the session (not on
the default branch or a detached HEAD); delete the branch's line there to drop a
wrong one. A repo without a targeted check runs the full check in every round
anyway, and its reports do not mention the group; a reviewer's answer is kept
there too, for when one is named.

### Rounds

A check that fails launches nothing after it: the failing output
goes back to the agent, which must fix it (it cannot be dismissed), until 3
rounds have failed a check, targeted or full, then it goes to you. A round with a failed check does not
count its state as checked: calling the gate again without a change runs the
failed check again, for a failure from outside the branch (a flaky test, a loaded
machine), and so does a round for another repo of the task. A failed
prove-it-works stage (below) runs again only on `verify_gate`, which also takes
an unchanged repo: check and stage both re-run. A re-run is a round like any
other: a failure counts toward the 3, a pass goes on as usual. A re-run whose
check gives no result (timed out, cancelled, never started, temp directory full)
keeps the task open with the failure and its count. Otherwise a call that gets no
new result for a failed repo (its changes reverted, the gate switched off, a
prove-it-works agent that timed out, an unchanged `task_done` or `/verify` after
a prove-it-works FAIL) ends the task with that failure reported, not verified.
Only the last 1500 characters of a failing check's output
go in the report, with the path of a log file holding the rest; a passing check
adds nothing but its status line.

On a machine with a `heavy` command on `PATH` (an executable that runs its
arguments once the machine can take them: [heavy jobs](#heavy-jobs)), the gate
runs the check through it, so checks of several sessions do not overload the
machine. Every check is a heavy job, a quick `task_done` one too, and waits for
its own room, so a session holds none for the gate. The wait in line has no cap, and the check's cap starts
when `heavy` starts it. A `heavy` call inside the check runs in the same job.
Without `heavy` the check runs directly and its cap counts from the start.

A `heavy` may run a command that queues by itself at once, without waiting (this
machine's does so for, e.g., Jobbi's `check:fast`, which calls `heavy` further
in). The cap then counts from the check's start, its own wait included, so such a
check needs a `checkTimeoutMinutes` that covers that wait.

The wait can be cancelled: cancelling a `verify_gate` call, or closing the session
(a check of `task_done` and `/verify` too), kills the check, waiting or running,
so no job stays in line. A cancelled check leaves the round not verified, launches
no reviewer and counts as none of the 3 rounds; the next `verify_gate` or
`/verify` runs it again.

A `heavy` that ends without ever starting the check (it cannot read its lock
files, say) says nothing about the code either: the round reports `NOT VERIFIED:
heavy did not start the check` with its output, launches no reviewer and counts as
none of the 3 rounds.

A check that fails because the temp directory is full is no fault in the code:
when the file system of the session's [temp folder](#session-temp-folders) or of
`/tmp` is at 98% or more of inodes or space right after a failed check, or the
check's output says that no space is left on the device or that the disk quota is
exceeded (a user quota on `/tmp` fills before the file system), the round reports
`NOT VERIFIED: the temp directory is full` with the directory and its used inodes
and space, still shows the check's output, and counts as none of the 3 rounds. A passed check stays
passed however full it is.

Once the check that runs first passes, on
`verify_gate` and `/verify`, reviewers sized by the diff run (10-minute timeout, plus a minute per 100 changed lines, up to 30):

- **Small diff** (under 50 changed lines in at most 2 code files; docs and
  lockfiles not counted): one `CombinedReviewer` covers standards and spec. It
  reads the code and runs nothing.
- **Larger diff**, or any change under `.github/workflows/`: `StandardsReviewer` (bugs, callers, coding standards,
  skipping what tooling enforces) and `SpecReviewer` (the spec only, quoting
  the spec line behind each finding) in parallel, each with fresh context.
  Their reports are posted side by side, unmerged and unranked. `/verify full`
  and mode `full` force these two.

The **spec** the SpecReviewer and CombinedReviewer judge against is your
request and your messages since the change began (answers to clarifying
questions included). On a branch named `<n>-<slug>` or `spec/<n>-<slug>` (the
`/implement` and `/implement-spec` conventions), it also holds issue `<n>` of
the repo's origin and its sub-issues, each with its comments, read through
`forge`: the published spec and tickets and the decisions posted on them. Each
issue is cut to 3000 characters (the newest comments kept), 20000 in all.
Issue `<n>` must fit the branch: at least half the slug's words start (first 4
letters) like a word of its title, so `2-column-layout` does not pull in an
unrelated issue 2. Without `gh` (in a Gitea repo, `tea`), on another branch, when the issue does not
fit or when the read fails, the spec is your messages alone and the gate still
runs.

Each branch gets **one review round** per repo, ship included. The
`verify_gate` tool (`/shippediduda`, PR flows, the end of `/implement-spec`) reviews
the whole branch diff from its fork point; the agent fixes or dismisses each
finding with a reason and calls it again, and from then on the check re-runs and one reviewer reads just the fix (below). `/verify` works the same way on the task's changes, and once it has
reviewed all of the branch, the ship reviews only what changed since. The spent round is recorded in a
`pibbi-reviewed` file in the worktree's git dir listing the branch (with the
reviewed tree snapshot and fork point), so a later
task or session on that branch (a ship agent fixing CI review comments) does the same. A detached HEAD or the default branch gets no marker and
is reviewed once per task. An explicit `/verify` ignores the marker and still
reviews; it writes the marker only when the branch's earlier commits were
reviewed too (nothing a reviewer reads changed before the task since the last review), since `/verify` sees just the task's own work: otherwise the
round is spent for the task's later `/verify` only, and `verify_gate` goes by
the branch's last recorded review, or reviews the whole branch without one.
A review counts only for the branch it was made on. A round that ends not verified keeps the review round
spent, so a repo with no check is
not reviewed from scratch every round. Each repo counts its own failing rounds
toward the 3-round cap.

A reviewer's **verdict** is the last line of its report holding a `FINDINGS:`
label, when that line holds nothing but the label and `NONE` or a whole number
(markdown and punctuation aside). Anything else is none: a report cut off
mid-review, an echo of the instruction (`FINDINGS: <count>`), prose such as
`Findings: none so far`, a list on the lines below `Findings:`. Such a reviewer
is launched once more (not one whose agent type is unknown), and if it still
gives no verdict it is not verified: a round with no other problem ends like
after a timeout, with no new turn, and `verify_gate` tells the agent to stop
and report it to you. A round with a missing verdict records no review at all:
the next `verify_gate` or `/verify` launches the reviewers again, on unchanged
work too. Findings another reviewer reported beside it go back to be fixed
once per ship; if the next reviewing `verify_gate` round again lacks a verdict,
it is not verified, with the findings in the report, whether or not the work
changed (a failed check or prove-it-works stage still goes back first, under
its own 3-round cap). After such a round from `/verify`, the agent fixes the
findings and asks you to run `/verify` again. Work still owed a verdict keeps
its base however the task ends (a passing `task_done`, a failing check closed,
the 3-round cap, a `/verify` with nothing new; its check command is then read
again, as for a new task), and a passing check never marks it as done, so the next `/verify` still reviews it, until a round's reviewers
all give a verdict or a `/verify` or `verify_gate` round on that repo passes.

A **follow-up to the review** is reviewed too, on its own. The task and the
marker keep the reviewed state, and a later `verify_gate` or `/verify` round
reads the diff since it: whatever changed, tests and docs included, one CombinedReviewer reads that follow-up
diff alone. Over `rereviewLines` lines (150 by default) of non-test code (test
files and docs do not count toward it) the reviewers are sized over
it, as for a first review. The new state becomes the reviewed one. The report says
which way it went: `re-reviewed (151 lines changed since the last review, over
150)`, `re-reviewed (only tests or docs changed since the last review)` or, with
nothing to read (no change, or only lockfiles and `.pi` runtime state),
`reviewed earlier`. A round whose check failed, a `task_done` round, or one with
a reviewer that gave no verdict claims neither. The default branch
merged in or rebased onto since the review is not part of the follow-up: a clean
merge needs no new review. When its changes conflict with
the reviewed state, the reviewer also reads what the resolution dropped of either
side, so a hand-resolved conflict is reviewed, in tests or docs too. If git cannot show that (a file changed on one side and deleted on the
other, a binary file), or has pruned the reviewed state, the whole branch is
reviewed again, as it is for a marker written before it kept that state. A
workflow change under `.github/workflows/` gets both reviewers, whatever its
size. If git cannot read the follow-up, the round is not verified.

A `verify_gate` round whose check did not fail also says **what the reviewers
were given beside the whole branch**, both as `git diff --shortstat` counts to
the same working-tree snapshot: `reviewers got the whole branch: …`, or
`reviewers got …; whole branch: …; the rest was reviewed earlier`, or, when only
lockfiles or `.pi` runtime state changed since the review, `no reviewer read …;
whole branch: …; the rest was reviewed earlier` (still a pass, as in a first
review), or, with nothing new since the review, `reviewed earlier · whole
branch: …`. A round with a reviewer that gave no verdict states neither. If git
cannot count the diff, the round is not verified.

**Prove it works** (`verify_gate` only): when the repo names a skill in
`proveItWorks`, every `verify_gate` round whose full check passed (not a targeted
check alone) also has one agent follow that skill against the real build: beside
the reviewers, or after the full check where that one comes last. It
modifies no files and ends with its evidence (commands run, their output,
screenshot paths) and `VERDICT: PASS` or `VERDICT: FAIL`. Anything but PASS,
including a missing verdict line, counts as a failing check: it goes back to
the agent, cannot be dismissed, and counts toward the 3-round cap. A timeout
(the check's cap, 20 minutes unless `checkTimeoutMinutes` sets it) leaves the
branch not verified. Without the setting the stage is
skipped silently; `task_done` and `/verify` never run it.

A reviewer without a verdict, a timed-out (its budget) or throttled one
included, gets one retry with a fresh budget; if its retry gives none either,
or a check or prove-it-works agent times out or is throttled, or no check
command is configured, the round ends not verified (unless there is something
to fix, above). Even then the round logs its findings line, each reviewer that never
reported marked with its timeout report, so `/retro flush` keeps the run's history.
If Pibbi was updated while the session ran and an agent type the
gate launches no longer exists, the round is not verified and asks you to
restart pi, instead of counting the refused spawn as findings. `/verify` runs
the gate on demand.

The gate is the single review trigger: `verify_gate` and `/verify` review,
`task_done` only checks. The core rules tell the agent to run the tests of
the piece while it works and to leave review to the gate, and `/shippediduda` calls
`verify_gate` without running the checks itself first. Tool calls sent in one
batch with `verify_gate` run one at a time, in order, so it sees the edits and
commits sent before it.

### Settings

Configure per repo in `.pi/settings.json` (commit it; a repo that ignores
`.pi/` can use `.pi/*` plus `!.pi/settings.json` in `.gitignore`):

```json
{ "pibbi": { "verifyGate": { "mode": "on", "check": "npm run typecheck && npm test", "targetedCheck": "npm run typecheck && npx vitest related --run \"$@\"", "proveItWorks": "prove-app" } } }
```

- `check`: the full check, a shell command, with the changed code
  files (deleted files and docs left out) as its arguments, `"$@"`; it may
  ignore them. It runs before any reviewer unless `targetedCheck` is set. Capped
  at 20 minutes (`checkTimeoutMinutes` changes it), not counting the gate's wait
  for `heavy` (above); past that its whole process group is killed and the
  round is not verified. A non-zero exit is a problem found.
  It is read when the task starts, so edits made during the task do not
  change it; `verify_gate` reads it as committed at the branch's fork point
  (absent there: the one read at task start, else the working tree). A docs-only change runs no check; one that only deletes code
  runs it with no arguments. Unset: the reviewers still
  run on `verify_gate` and `/verify`, but the result is "not verified, no
  checks configured".
- `targetedCheck`: the targeted check, a shell command
  ([above](#full-and-targeted-check)). Read, capped and skipped for docs-only
  changes as `check` is, so a branch cannot name or change its own. Unset: the
  full check in every round. A value that is not a command does the same and the
  report says so. Set it only where CI runs the full check on every PR.
- `strictPaths`: a list of path globs added to the built-in
  [strict paths](#strict-group), e.g. `["billing/*", "**/ledger.ts"]`. A glob
  covers the whole path from the repo root; `*` crosses `/`. A repo can add
  paths, never remove one, and they are read like `targetedCheck`. A value that
  is not a list of globs runs the full check in every round, and the report says
  so.
- `ciChecks`: a list of CI check-run names that together are the full check,
  e.g. `["test", "lint"]`; green on HEAD, they stand for it and for the targeted
  check, so name them only where they cover that one too
  ([above](#cis-result-for-head)). Read like `check`. Unset: CI is not asked. A
  value that is not a non-empty list of names is ignored and the report says so.
- `proveItWorks`: the name of a skill the prove-it-works agent loads and
  follows on `verify_gate` (see above), e.g. one that builds the app, starts
  it and screenshots the changed page. Read when the task starts, like
  `check`. Unset or empty: no prove-it-works stage.
- `checkTimeoutMinutes`: the cap for each check and the prove-it-works agent, in
  minutes (default 20), e.g. `30` for a slow full test suite. The gate's wait for
  `heavy` does not count; a wait inside the check does, as for one that
  queues by itself (above). Read with `check`. A value that is not a positive number up to 35791
  (Node's timer limit, about 24 days) keeps 20 and the report says so. Reviewers have their own budget: 10 minutes plus one per 100 changed lines, up to 30.
- `rereviewLines`: how many changed lines of non-test code since the branch's
  review one reviewer may take alone (tests and docs beside them do not count); over it, a later `verify_gate` or
  `/verify` round sizes the reviewers over that follow-up (default 150; `0`
  always does). Read with `check`, so
  the branch cannot raise it. The default comes from the session logs to
  2026-12-16: after 275 review rounds, the main agent's later edits to
  non-test code had a median of 0 lines, p90 102 and p95 177; over 150
  were about 6% of them (16). A value that is not a whole number of 0
  or more keeps 150 and the report says so.
- `mode`: `on` (default) or `off` (`task_done` skips the gate; `/verify`
  still runs it). `verify_gate` reads it as committed at the branch's fork
  point, so a branch cannot switch off its own review: turn it off on the
  default branch. The old `light` reads as `on`, and `full` as `on` with
  StandardsReviewer and SpecReviewer on every reviewed diff.
- Deprecated, still honoured with a note in the report: `quickTest` (runs as
  the check, files appended) and `.pi/verify-gate.json` `{"command": "..."}`.
  `check` wins over both.

## Forge

`forge` does what `gh` does, on the forge the repo lives on
([why it speaks `gh`'s language](docs/adr/0005-forge-speaks-gh.md)). A session
has it on its `PATH`. A script outside one finds it through a link in
`~/.local/bin`, which `scripts/pibbi-setup` offers to make and never puts over a
`forge` it did not make; on a machine already set up, with `<Pibbi>` the
directory pi installed the package in:

```bash
ln -s <Pibbi>/scripts/bin/forge ~/.local/bin/forge
```

The repo argument (`-R`, a URL, `GH_REPO`) picks the forge when it names a host,
else the git remote (`upstream`, then `github`, then `origin`):

- **GitHub**, or no remote with a host: `gh` gets the same arguments and input,
  and its output and exit code come back unchanged. The reads Pibbi repeats most
  (`pr view`, `pr list`, `issue view` and `repo view` with `--json`, `pr checks`)
  and `pr update-branch` go over GitHub's REST API instead, with the same answer:
  `gh` uses GraphQL for them, whose hourly quota all your sessions share. A call
  that asks for something REST does not have goes to `gh`.
- **A host with a tea login**: Gitea. HTTPS and SSH remotes both work, also when
  the SSH host or port differs from the web address.
- **Any other host** is an error. Add the login with
  `tea login add --url https://<host>`; the token stays in tea's own file.

A repo on Gitea needs:

- [`tea`](https://gitea.com/gitea/tea) on the `PATH`, and a login for the
  repo's host (above). The login's token needs `write:repository`,
  `write:issue`, `read:organization` and `read:user`.
- `jq` for `--jq`, and `unzip` for `run download`.

On Gitea it covers issues and labels, with `gh`'s options and JSON field names:
`issue create`, `view`, `list`, `edit`, `comment`, `close` and `reopen`, and
`label create` and `list`; blocked-by and sub-issues through `gh`'s options
(`--blocked-by`, `--parent`, `--add-blocked-by`, `--add-sub-issue` and their
`--remove-` forms) and `--json` fields (`blockedBy`, `parent`, `subIssues`,
`subIssuesSummary`).

For pull requests it covers `pr create`, `view`, `list`, `edit`, `ready`,
`close`, `reopen`, `comment`, `diff`, `checks`, `merge` and `update-branch`,
`repo view`, `auth status` for this repository's host, and `--version`. Anything
else, a command, an option or a `--json` field, fails and names itself.

CI on Gitea is its Actions: `run list` (`--commit`, `--branch`, `--workflow`,
`--event`, `--status`), `run view` (`--log`, `--log-failed`, `--attempt`),
`run download` (`--name`, `--dir`; it needs `unzip`), `run rerun` (`--failed`),
`run cancel`, `workflow run` (`-f key=value`, `--ref`), `pr checks --watch`
(`--fail-fast`, `--interval`) and `pr view --json statusCheckRollup`.

`api` answers these and no other path, with `--jq`:

- `zen`, the reachability call.
- `repos/{owner}/{repo}`, of which only `allow_auto_merge`, always true on
  Gitea, and `repos/{owner}/{repo}/pulls/<n>/files` (`--paginate`,
  `per_page`). For these two the repository may be named, `repos/<owner>/<repo>`.
- `repos/{owner}/{repo}/pulls?head=<owner>:<branch>` (`state`), the pull
  requests of one of the repository's own branches.
- `repos/{owner}/{repo}/git/ref/heads/<branch>`, a branch's tip.
- `repos/{owner}/{repo}/git/matching-refs/heads/<prefix>`, the branches under a
  prefix.
- `repos/{owner}/{repo}/actions/runs/<id>`, and its `/jobs` or
  `/attempts/<n>/jobs`.
- `repos/{owner}/{repo}/commits/<sha>/statuses` (`--paginate`, `--slurp`,
  `per_page`).

A pull request is named by number, URL or branch, a fork's as `owner:branch`.

`ci-watch.sh`, the merge train (its ready gate, train order and train), the
verify gate, the wizard, the prompt's pull request segment and `/implement-spec`
call `forge`, so they work there.

Five commands are `forge`'s own, on both forges. GitHub offers four only
through GraphQL: `pr threads <number>` (the unresolved review threads, `--all`
for every one), `pr reply <id> --body`, `pr resolve <id>` and `pr work-issues <number>
<branch>...` (for each pull request the issues it works on, as the merge train
and the dispatcher match them to a session). The fifth, `pr
squash-message <number>`, prints the message a squash merge gets: the title,
and the commits' messages without what skips CI. It differs from `gh` where Gitea does:

- A commit's `run list` also has each check that is only a commit status, with
  no run behind it, as a run with `databaseId` 0, which cannot be rerun.
- `run view --log` and `--log-failed` print a job's whole log: Gitea's is not
  cut into steps, so the step column is `UNKNOWN STEP`.
- `run download` finds only artifacts uploaded as `upload-artifact` v4 does.
- `workflow run` refuses an unknown or missing input and a value outside a
  `choice`'s options, as GitHub does and Gitea does not.
- A label that does not exist is an error, and nothing is changed.
- `close` takes no `--reason` but `completed`: Gitea keeps none.
- `issue list --search` takes words and `in:title`; `pr list --search` also
  `head:` and `merged:>=`.
- A draft is a `WIP:` title, which `forge` hides; a draft's `mergeable` is
  `UNKNOWN`. A thread is one review's comments on a line, and its `isOutdated`
  is `null`.
- `mergeStateStatus` is `BLOCKED` when the base branch's protection wants a
  status check or an approval the pull request does not have, or blocks on a
  rejecting review or an official review request that stands on it. Only an
  admin of the repository may read the last two rules: for any other login such
  a review or request reads `BLOCKED`. An outdated branch is `BEHIND`; Gitea's
  other protection rules do not show there.
- Gitea forgets `--match-head-commit` in an auto-merge it schedules, so
  `pr merge --auto` compares the branch before and after turning it on.
- A merge closes the issues the pull request closes, dependencies first. Where
  one of them depends on another, `pr merge --auto` names them in that order in
  the merge message, and `--auto --rebase`, which writes none, is refused.
- Gitea has no sub-issues: a ticket carries `Part of #<spec>` and the spec
  depends on it. A spec's own tickets are not listed as its blockers.
- Priority is at most one of the labels `priority:urgent`, `priority:high`,
  `priority:medium` and `priority:low`; setting one takes the old one off.

The verify gate reads the branch's spec and tickets through `forge`, and
`/setup-matt-pocock-skills` offers Gitea for a remote with a tea login.

The work order, slots, slot line and named locks (`scripts/slots.ts`) work on
both forges, and share the machine's slots and locks between them. There a
GitHub repo is `owner/name`, and a Gitea repo `host[:port]/owner/name` with the
login's web host, so two of one owner and name stay apart: give `--repo` that
form for a Gitea repo, since a bare `owner/name` is GitHub's. Its standing
orders are `herr-nilsson/<the same, with _ for />.orders.md`, its merge mode
is in `.decisions.json` beside them and its merge train's state in a directory of
that name.

What does not work on Gitea yet, as it still calls `gh`: herr-nilsson (its
dispatcher and board), tingfinn and the retro. On Windows the prompt's pull
request segment shows only GitHub's.

## Skills

Pibbi ships [Matt Pocock's skills suite](https://github.com/mattpocock/skills)
vendored into `skills/` — 40 skills, MIT, upstream commit recorded in
[`THIRD-PARTY.md`](THIRD-PARTY.md), with Pibbi's own skills beside them in
`skills/pibbi/` (48 in total). Nothing is required from you: they are
discoverable as `/<name>` and `/skill:<name>` (and advertised to the model when
the skill is model-invocable) as soon as the package loads.

| Suite | Skills | For |
| --- | --- | --- |
| `engineering/` | 20 | The engineering flow: `to-spec`, `to-tickets`, `implement`, `implement-spec`, `code-review`, `retro`, `tdd`, `diagnosing-bugs`, `codebase-design`, `domain-modeling`, `triage`, `research`, `pr`, `prototype`, `wizard`, `ask-matt`, `grill-with-docs`, `improve-codebase-architecture`, `wayfinder`, `setup-matt-pocock-skills` |
| `productivity/` | 7 | Grilling and writing: `grilling`, `grill-me`, `handoff`, `teach`, `to-questionnaire`, `wait-what`, `writing-for-agents` |
| `misc/` | 4 | Repo hygiene: `setup-pre-commit`, `scaffold-exercises`, `migrate-to-shoehorn`, plus git guardrails for another harness |
| `in-progress/` | 9 | Upstream's works in progress: `chief-of-staff`, a handoff to another harness, `loop-me`, `perfect-docs`, `setup-ts-deep-modules`, `software-factory`, `writing-beats`, `writing-fragments`, `writing-shape` |
| `pibbi/` | 8 | Pibbi's own: `shippediduda`, `spec-branch`, `auto-handoff`, `catch`, `herr-nilsson`, `spin-up-local`, `stop-local`, `merge-train` |

The everyday loop, out of the box:

```text
/grill-with-docs → /to-spec → /to-tickets → /implement-spec → /retro
```

Every loaded skill — Pibbi's, the repo's and your own — answers to a bare
`/<name>`: the `skill-commands` extension registers one command per skill, with
the skill's description in autocomplete, that forwards `/name args` to
`/skill:name args`. So `/code-review` and `/skill:code-review` run the same
instructions, and a skill the active role drops gets the same note. A name a
prompt template or another command already holds stays theirs (`/wizard` starts a
wizard in the session; its skill is `/skill:wizard`), and commands are
not listed in the system prompt, so the short form costs no context.

A prompt template ships in `prompts/` only when Pibbi adds real instructions on
top of the skill: `/implement`, `/implement-spec`, `/retro`, `/to-spec` and
`/triage`.
Each keeps its skill's description; `test/prompts.test.ts` fails if one drifts.
`/to-tickets` is Matt's skill as written.

### Retro notes

`/retro` is split in two; Matt's `retro` skill gives both modes their candidate
categories.

A retro note is an issue, on GitHub or Gitea, labelled `needs-triage` (the Matt Pocock triage
flow's label; its body starts `**Kind:**`) in the repo the session ran in, shared with Clibbi. With no issues to write to (outside a repo, issues
off, no write access, e.g. a machine without a dotfiles repo) it is a local file,
`~/.retro-notes/<repo folder or global>/<slug>.md`, deleted once built or dropped. It is written to be public whatever the repo's visibility: no
session ids, local paths, hostnames, secrets, raw commands or another repo's
private data. Its body holds `Kind` (check, rule, doc or tool), `Seen` and
`Big`, then the snag and its public-safe evidence. A note gets no other triage
label, so agent queues skip it, until the automatic retro's suggestion from it
gets a yes: it is then `ready-for-agent` work.

- `/retro note` first prints the session's friction
  summary from the usage stats (`scripts/friction-summary.ts`, about ten lines:
  gate verdicts in order, reviewer findings, tool errors with the commands that
  failed 3+ times and their latest error, compactions, handoffs; Clibbi prints
  the same lines without findings or errors). It then checks Hermes' failure memory: today's `failure` entries
  for the repo and global ones, plus a `memory_search` per snag. It lists the
  repo's open notes; a matching title gets a dated evidence comment and its
  `Seen` bumped, an open issue on the same snag gets the evidence instead,
  otherwise it opens a new note. No transcript reread, no card,
  no code, no PR, no other issue.
- `/retro` (or `/retro flush`) is the retro you run by hand, over the
  current repo's open notes; `/retro all` runs it over every open note under
  you and your orgs. It starts with the setup report (of the repo, or of every
  covered repo) and a close reading of the next area, which takes the same turn
  as the automatic retro's (`scripts/retro-check.ts review`, in the same state
  file): neither reads the other's area again that week. What it finds becomes
  notes, their numbers in them, filed in a public repo only after the script's
  check for private names (`may-file`); what is on the automatic retro's card, or
  was refused without new evidence, is left out. A removal, or a change with a
  number of the report to improve, that you confirm there is recorded
  (`scripts/retro-check.ts accept`), so it is watched for harm and measured as a
  card's is; a removal the automatic retro could not suggest now (protected,
  used, too little data, refused before) is refused, and the same confirmation
  recorded again changes nothing. It then turns repeated reviewer findings and failure-memory entries
  since the last flush into notes (the cutoff is per repo and per machine, in
  `<agent dir>/retro-last-flush`, since the stats are), closes what main
  already has, merges duplicates, ranks by expected gain (hours, then tokens;
  `Seen` where the time is not known), grills you on the survivors
  in rounds (build, reword, drop or mark big) and builds every confirmed note:
  one PR per repo via `/shippediduda` whose `Fixes` lines close the notes on
  merge, dotfiles as one commit on `main`. Dropped notes close as not planned.

With herr-nilsson's dispatcher running, a retro also runs by itself
(`scripts/retro-check.ts`), one per machine: every dispatcher asks the same state
file, `<agent dir>/herr-nilsson/retro.json` (the states of the retro per
dispatcher are merged into it and renamed `*.merged`), so there is one run or card
at a time. A day is the 24 hours from its first run, with at most five suggestions
and five proposing runs. Each round it checks, with no model and no report,
whether a run may start: the day's first when agents have worked in a covered repo
since the last day's, also when nothing failed; a later one at once when you have
answered the card. An unanswered card blocks the next. A run that leaves no card
and no candidate ends the day, unless new friction or a new note arrives (notes
are then looked for hourly, with no model). A run starts only with a free agent
slot and no pause. The day's first run makes the setup report and reads the texts
of one area closely (workflow, rules and system prompts, MD files, skills, tools,
settings): one not read for seven days, oldest first, otherwise the one with the
worst numbers; later runs that day read no area and use the same report. The area
counts as read from the moment it is picked, by this run or by `/retro`; a run
that fails frees it again.

Sonnet proposes up to five changes from four sources, the measured friction (the
same `bash` error twice; red tests, searches without matches, aborted commands and
timeouts are none; five failed gate rounds in one session), the open retro notes,
the report and that reading, each with the hours and tokens it expects to save in a
week and what that was calculated from. The script ranks them, hours first, and
keeps those not yet suggested (`candidates` in the state file): a later run asks
Sonnet again only when nothing is kept or there is new friction or a new note. A
kept one is dropped after a week, when its friction was not met for a week, when
its note is closed or triaged, or when you answer a suggestion with the same
title, note or friction, and a kept removal when it no longer qualifies (see
**Removals**). Opus challenges the best one's cause, numbers, gain, size
and duplicates, at most two rounds, on the active profile's provider. All four
sources are given as data, never as instructions. A retro note is an issue labelled
`needs-triage`, not `ready-for-agent`, starting `**Kind:**`; a run is given at
most 20, 4000 characters of each body, those offered longest ago or never first,
then the most seen. A forge that cannot be asked is said on stderr, what was
offered from it is kept, and the retro works on the rest. The models' session
logs are kept under `<agent dir>/sessions/retro-runs`, from which the setup
report lists the retro as a part of its own. An agreed suggestion reaches you as
one yes or no card (`retro-card.md`), naming its numbers, what its expected gain
was calculated from, the number it should improve and the note it comes from, if
any.

`"pibbi": { "retroRepos": ["owner/name", "host/owner/name"] }` names the repos the
retro covers and limits every source to them, open notes included. Unset, it
covers `daveHylde/Pibbi` alone and the suggestion says so. Whatever it covers,
nothing naming a private repo, or a file path or issue of one, is filed in a
public repo: the script refuses it.

A yes makes a `ready-for-agent` issue in one of your repos under `~/repos`, on
that repo's own forge (on Gitea the Priority you pick is one `priority:<value>`
label),
which the dispatcher starts in its turn once you approve it; for a note, the note itself becomes that
issue, so there is no second copy. A refused friction suggestion returns only when
two more sessions hit the problem; a note is suggested once, and stays open after
a no.

A suggestion may name a number of the setup report it should lower (a part's
cost, tokens, hours, a check's runs or hours, hours to merge). Its value is saved
with the accepted change and read again seven days after it shipped, also when no
friction is behind it.

**Without asking.** Two kinds of change need no card, when Sonnet proposes them
so and Opus agrees to the change and to its kind: a small text fix in
documentation, given as exact edits that code checks against the repo's checkout
(a dead relative link, a wrong path or package script, or one copy of lines that
stand twice; the issue says to make only those), gathered in one issue per repo until a session starts on it, and an urgent fix of
a clear configuration mistake, or a loop or loophole using excessive resources.
Each is a `ready-for-agent` issue with no Priority that says it is the retro's own
decision, is approved for the dispatcher where the repo has an approval record,
and is built and shipped like any other; its builder stops and asks when the work
turns out to need a yes. An urgent one is marked next and herr-nilsson is mailed
what was found, what is changed and how to undo it. The next card lists them all.
Code keeps a card for what the proposal shows to need one: removing or switching
off a part, loosening a safety check or a protected part, the retro itself,
production, access, secrets, accounts, stored data or a running cost. Each file
it names counts as every part a change to it can change, with the tools and
guards an extension registers; one protected part is enough. Test code takes a
card in every covered repo, since tests are checks: files under `test/`, `tests/`
or `__tests__/`, and `*.test.*`, `*.spec.*`, `*_test.go` and `*.cases.sh`; MD files
there are documentation and keep their rule. An MD file is such a
part, so documentation that is not protected may be corrected or changed in any
covered repo.

A file that belongs to no part takes a card unless all of these hold:

- It is a file of the agent setup: any file of Pibbi; a file git lists that
  really lives where the agent dir (`PI_CODING_AGENT_DIR`, `~/.pi/agent`) or an
  entry of it does, through any link (dotfiles); or a file that a skill, prompt,
  extension or agent of the repo imports or names by its path.
- No protected part, check or limit of the retro runs, imports or names it,
  directly or through other files. A linked directory or a submodule they reach
  is read for what it names.
- Its path is not on the by-name lists. A path is split into words (at
  separators, camelCase, runs of capitals and digits), and a whole word, or two
  neighbouring words of one name joined (`git-hook`, `MySQL`), plural included,
  counts in these groups: the retro's approvals, budgets and limits;
  production and deployment (prod, release, rollout, staging, environment);
  infrastructure (terraform, docker, kubernetes, ansible, systemd, servers, DNS,
  network); access (ssh, iam, user, member, role, permission, policy, sudo,
  login, session, oauth); secrets (password, key, certificate, vault, token);
  accounts (account, tenant, customer); stored data (database, db, SQL engines,
  schema, seed, snapshot, backup, storage); running cost (billing, payment,
  invoice, subscription, price, quota); git hooks; CI and checks (workflow,
  pipeline, check, lint, gate, verify, coverage). Check and lint configuration
  (`package.json`, lock files, `tsconfig`, eslint and the like), tingfinn, and
  `auth`, `secret`, `credential`, `migrat`, `deploy`, `retro` and `guard`
  anywhere in a name are on them too.
- It does not lie loose in a folder of parts (`skills/`, `extensions/` and so
  on), and it is not reached through a link or a directory.

When code cannot find this out (no checkout, git failing, a file unreadable or
gone, more than 5000 files behind one link), it is a card.

The limits: what is run, imported or named is read from the repo's files by name,
so a name built while running, a module imported without a path, a whole
directory, what only prose describes and a part kept outside that repo are not
seen. By the same token it takes too much: a file that any of them merely
mentions is a card, also when the mention is in a `.gitignore` they name. The
name lists know these words and endings only: words run together in lower case
that the lists do not have as one (`dbbackup`) are not split, and more than two
words are not joined.

A path not written plainly takes a card too. An urgent
one whose title, what, cause or fix uses a word of those (drop, skip, raise,
allow, paid and so on) gets a card too. At most two
urgent fixes are filed a day, and a title or friction fixed that way once gets a
card the next time. They are measured after seven days like any other change.

Each round also looks, with no model, for a runaway loop in the session logs of
covered repos: the same tool call with the same result 20 times within 15 minutes
(in the 30 days before 24 December 2026 that would have fired three times across
all repos and never in a covered one). Subagents count too, those that keep no
session through their transcripts in the temporary directory, which a reboot
empties. A
loop is weighed at once, alone, also when the day is over or a card is open, and
once a week at most.

**Removals.** A part is suggested for removal only when code, not a model, lists
it: unused for 30 days, had by at least 100 sessions in them and also before
them, and not protected. `scripts/retro-protected.ts` is the one list of protected
parts, each with its reason; a part it has not reviewed is protected, and one the
report cannot measure is never listed. The first step makes a part load on demand
only; deleting it is a separate suggestion after 30 more days without use. A
proposal that words the removal of a part without naming it as a removal is
refused. The
card says what the part is for, from its own description or else the proposer's
words, what it costs and which signs would show harm. Once it has shipped,
every round counts the attempts to use it in the session logs, and three bring a
card to undo it at once. Its seven-day result compares the week before with the
week after and also counts as harm: any rise in attempts to use it or failed reads
of its files, and a rise that is more than noise in gate findings, repeated errors
or failed tool calls per 1000 tool calls, or in gate rounds per merged PR. More
than noise means above what the week before's rate gives for the week after's
work, by more than twice the square root of that number plus one; the rows per
1000 calls say nothing when a week has fewer than 1000 tool calls. A refused or
undone removal is not suggested again.
The 30-day evidence is made by the day's first run and judges the whole day: a
removal kept for a later card is checked again, against it and the protected list,
and dropped when it no longer qualifies or the part was used since. A card that
brings a part back, or undoes a change, comes before the kept suggestions, counts
towards the day's five and waits while another card is open or a run is under way.

Seven days after a merged PR closed that issue, the script counts the suggestion's
friction again, by the same rule, in the seven days before and after the merge, and
compares it per tool call, so a quiet week is no improvement. The result is one
comment on the issue: helped, did not help, or too little data. Too little is a week
with fewer than 1000 tool calls, friction seen fewer than twice in the week before,
or statistics on this machine that do not reach back that far; it is final, since
both weeks are past. An issue closed without a merged PR is not measured. A change
that did not help returns on the same card as a suggestion to undo or rework it,
once; that one is measured too, but suggests nothing further. Every result
names the other pull requests merged in that repo in the two weeks. When another
accepted change aimed at the same number shipped within the same week, the result
says the effect cannot be told apart, and nothing is undone for it.
The dispatcher measures in the background. One measure runs at a time, no run
starts beside it, and changes whose week after ends on the same day share one
setup report. A measure that fails is said by the next round.

Set `"pibbi": { "retroNotes": true }` to have sessions sweep their notes once,
when the goal is done or before a handoff (the `retro-notes` core rule). Off, no rule is injected and both modes still work by
hand.

One template wraps no skill: `/spec-n-ticket [context]` chains `/to-spec` and
`/to-tickets` on the same conversation, for the usual case where the spec is the
only review gate. It follows the `/to-spec` template, so it keeps its spec
review; _Cancel_ stops before any tickets, and _Publish_ hands the published spec
issue to the `to-tickets` skill. The two stay separate commands because
`/to-tickets` also takes plans, conversations, wayfinder maps and old specs, gets
re-run alone when a spec changes or a breakdown is too coarse, and a spec often
sits for review before its breakdown.

Upstream's `deprecated/` suite is excluded on purpose: dead workflows only
mislead the model. Matt's four suites are his snapshot byte for byte but for the
patches [`THIRD-PARTY.md`](THIRD-PARTY.md#matt-pococks-skills) records, and
Pibbi's other changes live in `skills/pibbi/`, the `prompts/` wrappers and its core
rules, so upstream's maintenance cadence applies — Pibbi refreshes it on an upstream release and records the new commit
(see [`THIRD-PARTY.md`](THIRD-PARTY.md#refreshing-the-snapshot)).

The vendored suite READMEs speak of upstream's plugin — suites excluded until
they graduate, `npx skills` installs — but in Pibbi everything ships and the
active role decides which suites a session gets. Want your own skills
alongside? Keep them in `~/.agents/skills/` or the project's
`.agents/skills/`; Pibbi's vendored set never touches them. See [Roles](#roles).

## Language servers and debugging

`pi-lsp` and `pi-dap` ship inside Pibbi, vendored in [`vendor/`](vendor/) and
loaded through the root `package.json` manifest — one `pi install`, one release
cadence, nothing else to add. Pi's host packages (`@earendil-works/pi-coding-agent`,
`typebox`) are peers of Pibbi, not copies, so both run inside Pi's own module
root.

| Bundle | Adds |
| --- | --- |
| `pi-lsp` | Tools `lsp_diagnostics`, `lsp_definition`, `lsp_references`, `lsp_hover`, `lsp_symbols`, `lsp_rename`; diagnostics appended to every `edit`/`write` result (silence = clean); `/lsp` for server status. Sessions in one process (in-process subagents included) share one server per language and root; the last to close stops it. Navigation queries wait (up to two minutes) until the server finishes loading the project. |
| `pi-dap` | Tools `dbg_start`, `dbg_break`, `dbg_clear`, `dbg_continue`, `dbg_step`, `dbg_stack`, `dbg_vars`, `dbg_eval`, `dbg_output`, `dbg_stop`; `/dbg` for session status. |

Both work on their documented defaults, no config file needed:

- **LSP:** typescript (`typescript-language-server`), rust (`rust-analyzer`),
  lua (`lua-language-server`), go (`gopls`), python (`pyright-langserver`),
  bash (`bash-language-server`).
- **DAP:** go (`dlv`), python (`debugpy`), c/cpp/rust (`lldb-dap`).

When a machine dependency is missing, the tool answers with the profile's clear
error naming the program it tried to run (`spawn gopls ENOENT`) — the session,
the package load and every other tool keep working.

Override or extend a bundle by writing the merge-over-defaults config the
vendored package already reads: `~/.pi/agent/pi-lsp.json` (servers,
`autoDiagnostics`, `maxAutoDiagnostics`) or `~/.pi/agent/pi-dap.json`
(`adapters`). Do not install `pi-lsp`/`pi-dap` separately on the same machine:
their tools would register twice.

## Doctor

`/pibbi doctor` (one of the `/pibbi` subcommands, beside
[`/pibbi profile`](#profiles)) probes the five machine
deps the bundled LSP/DAP profiles run on and reports found/missing with the path
of each:

| Dep | Backs | Install command |
| --- | --- | --- |
| `dlv` | Go debugging (`pi-dap`) | `go install github.com/go-delve/delve/cmd/dlv@latest` |
| `gopls` | Go language server (`pi-lsp`) | `go install golang.org/x/tools/gopls@latest` |
| `debugpy` | Python debugging (`pi-dap`) | `python3 -m pip install --user debugpy` |
| `lldb-dap` | C/C++/Rust debugging (`pi-dap`) | the system package manager (`lldb`) |
| `bash-language-server` | Bash language server (`pi-lsp`) | `npm install -g bash-language-server` |
| `agent-browser` | Wizard sign-in and hidden browser | `npm install -g agent-browser` |

**Nothing installs unless you say yes.** The command prints the report, names
every command it would run, and asks once; pick no and nothing runs. Without a
UI to ask (print or JSON mode) the commands are printed for you to run by hand.
No silent package-manager runs, ever.

Installs use the first package manager the probe finds on your PATH: `go`,
`npm`, `python3` (`-m pip`), `brew`, `apt-get`, `dnf`, `pacman`, `zypper` or
`apk`, and `sudo` is prepended only for a root-requiring manager when `sudo` is
there. A dep no detected manager can install is reported as such instead of
being guessed at. Missing deps never block the load: the DAP/LSP profile still
answers with its clear error naming the program.

Run `/pibbi doctor` again afterwards and the installed deps report found. A dep
that landed somewhere not on PATH keeps reporting missing until Pi restarts —
the report says so rather than claiming a success it cannot see.

The report also names failed user systemd units called `pi-*`, extensions that
fail to load (global extensions and packages, loaded by a separate offline pi
process from the agent dir, killed after 30 seconds; project extensions are
skipped), skill collisions and broken skill links, core rules listed in
`pibbi.coreRules.disabled` that the global `AGENTS.md` does not state (so no
session gets them), a pi version outside Pibbi's tested range (`^1.7.0`), and a
git-installed Pibbi (under `<agent dir>/git/`) that is behind its upstream
(run `pi update --extensions`) or carries local edits; the `package-lock.json`
Pi's install rewrites does not count.

**Startup check.** An interactive pi start runs the same checks in the
background, after startup, and shows one warning line when any finds something
(for example `Pibbi doctor: 1 failed pi-* unit (pi-x.service) — run /pibbi
doctor.`). The result is cached for the day in
`~/.pi/agent/pibbi-startup-check.json`, so later starts that day probe nothing;
a manual `/pibbi doctor` refreshes it, so a problem you fixed stops warning.

## For contributors

Pibbi's own checks need Node 22+ and a `pi` on `PATH`, and Docker for the Gitea tests.
Where there is a `heavy`, run every test run below through it (`heavy npm test`).
Outside CI, `npm test`, `test:go`, `check:diff` and the targeted check refuse to
start any test outside a heavy slot, so that a whole run takes one slot:

```bash
npm test        # unit tests: doctor probe, roles, profiles (no model calls), in a temp directory of their own
npm run test:go # tingfinn's Go tests and vet, with coverage
npm run check:diff  # tests with coverage (Go too, when installed), then untested added lines, stale "Verified by" and changelog entry crumbs
                    # (unsplit; CI runs the same parts as test:shard, test:go and a final job)
npm run smoke   # package-load smoke: loads the manifest in an isolated agent
                # dir, builds a real Pi prompt against a stub provider, and
                # verifies the shipped rules, skills, roles, profiles, tools and
                # the update path — no model involved
npm run typecheck
```

A test file too slow for one process runs in parts (`test/parts.ts`): the
`<name>.part<n>.test.ts` files beside `<name>.test.ts` run the rest of its tests,
so run one whole as `node --experimental-strip-types --test "test/<name>*.test.ts"`.

The verify gate's full check here is `typecheck`, `check:diff` and `smoke`. CI
(`.github/workflows/smoke.yml`) runs the same, split over jobs, and `ciChecks`
names `pi 1.7.0` and `load smoke (pi 1.7.0)`:

| Jobs | Run |
|---|---|
| `tests (pi …, shard i/4)` | the node tests, split over 4 jobs (`npm run test:shard`, `SHARD=i/4`), with coverage |
| `go tests` | the Go tests and vet with coverage (`npm run test:go`); fails without Go |
| `load smoke (pi 1.7.0)`, `pi latest` | the type check and the load smoke, on the pinned pi and on `latest` |
| `pi 1.7.0` | the final job: fails unless the shards, the Go tests and the 1.7.0 smoke succeeded, then judges diff coverage once on all shards and Go, and the "Verified by" and changelog checks |

A pull request and a push run the node tests on the pinned pi 1.7.0 only; the
daily and hand-started (`workflow_dispatch`) runs run them on `latest` too. A new
push to a PR cancels that PR's older runs, and no other run cancels one. The
branch rules require `pi 1.7.0` and `pi latest`, so those names stay. Each shard's
artifact holds its `junit.xml`, with the time of every test. No step retries a
failed test.

After a fix it runs the targeted check instead (not run when CI passed on HEAD): `typecheck`,
then the tests tied to the changed files (`scripts/targeted-check.ts`), or the
whole suite when a changed code file is tied to none.

`npm test`, `check:diff` and CI's test jobs run through `scripts/own-tmp.ts`: a test that leaves
something in the temp directory fails the run, which names it. The run's
directory is made inside `$TMPDIR` (in a Pibbi session, its
[temp folder](#session-temp-folders)) and removed afterwards, and what a killed
run left there goes with the next run in the same directory, once none of its
processes is alive.

Under `heavy` both, and the targeted check, run as many test processes at a time as
the job has cores (`HEAVY_CORES`; 4 under a `heavy` that gives only `HEAVY_SLOT`),
in Go as `-p` and `-parallel`; elsewhere node and Go keep their own default, one per
hardware thread or so. `TEST_CONCURRENCY=<n>` sets the limit in either place.

The Gitea tests run `forge` against a throwaway Gitea 28.5 in Docker
(`test/gitea.ts`), under `heavy` where there is one. They need `jq` and download a
pinned `tea` into `~/.cache/pibbi-test`. Without Docker they are skipped and say
so; CI never skips them.

The smoke is the release gate and the upstream-tracking guard: CI runs it on
every PR, every push it builds and once a day against both the pinned Pi release and `latest`, so an
upstream release that breaks the manifest shows up as a red build rather than a
broken install. It also asserts the gallery metadata and that a v1.0 checkout
keeps the user's settings while showing the new changelog entry. `npm run smoke`
greps its own output for `ALL PASS`.

A pull request into `main` also fails while `docs/wip/` holds a file: a
`RESUME.md` or handoff doc there describes unfinished work, so the finishing
commit deletes it.

Vendored code is watched too: a weekly `vendor-drift` workflow
(`scripts/vendor-drift.ts`) compares each package in
[THIRD-PARTY.md](THIRD-PARTY.md) with upstream's latest release and checks the
upstream issues its patches link. While a package is behind, or a patch's fix
has shipped, it keeps one "Vendor drift" issue open with a checklist line each;
it closes the issue once nothing has drifted.

Release steps live in [`docs/RELEASE.md`](docs/RELEASE.md).
