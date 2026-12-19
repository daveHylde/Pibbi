# Pibbi 2.0 — absorb the local Pi setup

Status: implemented (2.0.0), except the **Additions** below (pending). Produced by a grilling
session; every decision below was chosen explicitly. Shipped as one PR. Where the built code
differs from the text below, the notes marked **Built:** win; where an **Addition** contradicts
an earlier line, the Addition wins.

## Additions (2026-12-03 grilling, pending)

Confirmed in a second grilling: finish this branch as one PR (no per-ticket split), and add:

| # | Addition | Choice |
|---|---|---|
| A1 | `context7-mcp` skill | Moves to `skills/` with a `/context7-mcp` prompt. No longer personal. |
| A2 | `vendor/pi-opencode-go-rotation` | Vendored under `vendor/` with a `THIRD-PARTY.md` entry and upstream license; registered in `pi.extensions`. Its local path package leaves `settings.json` `packages` (overrides #16). |
| A3 | `anthropic-account.ts` | Moves to `extensions/`. Strip the `~/.claude-pi` / `~/.claude-pi-work` literals: config dir from `CLAUDE_CONFIG_DIR`, falling back to `~/.claude`. Hidden unless the provider is claude-bridge. **Built:** with `CLAUDE_CONFIG_DIR` unset it also tries `~/.claude.json`, where Claude Code keeps the default dir's account record; the dotfiles copy also showed for `anthropic`, the shipped one does not. |
| A4 | `jev.ts` | Moves to `extensions/`, default on, toggleable. Wizard step (`/pibbi-setup`) asks for the Requesty endpoint and checks `REQUESTY_API_KEY`; values land in `pibbi-host.json` `jev`. Without a key the tool does not register and doctor reports it as disabled, not an error. Requires `pi-typesafe` (already a dependency). |
| A5 | Agents and `ext:jev` | With jev shipped, the shipped agent files list `ext:jev` again; the personal jev-enabled overlay copies in dotfiles are deleted in the cleanup commit. |
| A6 | slim (#38) | **Built:** personal lists live in `pibbi-host.json` (`hiddenSkills`, `hiddenSkillsByPath`, `hiddenSkillsOutside`, `lazyGroups`, `toolGroups`, `descriptions`, `guidelines`), not #38's `pibbi.slim.*` in `settings.json` — this spec's host-config file (#11) wins over #38's wording. Drift self-sync opens a PR on `slim-sync/<pi version>` from a dev checkout (wt worktree, session model, typecheck + tests), never commits to the default branch, skips while a `slim-sync/*` PR is open, 6 h cooldown per drift set; a plain install only reports. The baseline is the shipped `config/slim-baseline.json` only (agent-dir copy and `~/.local/bin/slim-sync` no longer read). Doctor names an agent-dir `slim` as a twin. `jev` keeps its shipped group and overrides (A4). |

All moved pieces follow #18: default on, role-gated, toggleable in `pi config`.

**Built (A4/A5):** `pi-typesafe` was not a dependency (its peer range fails on Pi 1.x), so its
library modules are vendored under `vendor/pi-typesafe/` and `@typesafe-ai/sdk` is exact-pinned.
`extensions/jev.ts` reads `pibbi-host.json` `jev.endpoint` / `jev.model` (defaults
`https://router.requesty.ai`, `typesafe/jev-1.14.0`); the key is `REQUESTY_API_KEY` from the
environment. Role id `jev` (on for `developer`, off for `designer`); doctor lists a local `jev.ts`
as a twin. The wizard step is skippable and checks only that the key is set (no live request).
CorrectnessReviewer and SpecReviewer list `ext:jev`, byte-identical to the dotfiles overlays.

## Problem

Pibbi ships an opinionated distribution, but the machine's real setup lives outside it:
`~/.pi` is a symlink to `~/dotfiles/pi/.pi`, which tracks 91 files — every loose extension,
agent, prompt, theme and config JSON — plus 12 npm packages installed separately and one
patched local fork. A fresh machine gets nothing from `pi install git:github.com/daveHylde/Pibbi`.

## Decisions

| # | Decision | Choice |
|---|---|---|
| 1 | Scope | All of `~/.pi/agent`: extensions, agents, prompts, themes, skills, package list, and the settings values Pibbi governs. Machine state (auth, keys, sessions, caches, trust) stays local. |
| 2 | Personal vs public | Personal/machine-bound code stays in dotfiles (already stowed, tracked, revertible). Published Pibbi carries nothing personal. |
| 3 | Third-party packages | Declared as exact-pinned `dependencies`, re-exported through `node_modules` paths in `pi.extensions`. Vendor only what is patched. |
| 4 | Done state | `pi install` + a setup wizard reproduces behaviour. `~/.pi/agent` holds no custom code. |
| 5 | Settings | Pibbi merge-writes its governed keys on load when absent; doctor reports drift. Never auth/trust/sessions/caches. |
| 6 | Other config JSON | Merge-write the policy ones (`subagents.json`, `pi-vcc-config.json`, `hermes-memory-config.json`, `pi-rtk-optimizer/config.json`, `mcp-adapter.json`); wizard owns machine-bound ones (`pi-lsp.json`, provider/model entries). |
| 7 | Release | 2.0.0, breaking. Exact pins on every absorbed package; doctor flags drift from the pin. |
| 8 | Sequencing | One big PR, then one cleanup commit in dotfiles. |
| 9 | Verification | Local-path install from a worktree (`pi install /path`, live, no copy) with the migrated dotfiles copies disabled via `pi config`; swap to `git:` after merge. |
| 10 | Overlaps | Only the known `tool-rows` duplicate is resolved now (Pibbi's `tool-rows-lib.ts` wins, local deleted). Everything else ships alongside existing extensions; conflicts fixed in the PR. |
| 11 | Personal literals | Stripped to placeholders. Host behaviour restored by `~/.pi/agent/pibbi-host.json`, read if present, ignored otherwise. |
| 12 | Tests | Ported into `test/`, wired into `npm test` and CI with the existing 8 files. |
| 13 | Skills | Paired skills travel with their prompts. `graphify` is deleted outright, not moved. |
| 14 | Enforcement | Doctor flags any extension/agent/prompt/theme in `~/.pi/agent` that no installed package ships. |
| 15 | Leftovers | Local `skills/auto-handoff` is a duplicate → dropped (**Built:** kept and shipped — `context-nudge` names the `auto-handoff` skill, so it is no longer a duplicate; triggers updated to 100k/175k). `APPEND_SYSTEM.md` content folds into Pibbi's core rules → file deleted. |
| 16 | Packages array | The 12 absorbed entries leave `settings.json` `packages`; Pibbi is the single source. The patched rotation fork stays listed as a local path package. |
| 17 | Baseline | Pibbi ships and owns `slim-baseline.json`; `/slim` regenerates it, doctor checks it. (**Built:** doctor reports the `slim-drift.json` slim writes when upstream moved past the baseline.) |
| 18 | Role gating | Incoming extensions join the role system like today's: `developer` gets the full set, `designer` stays lean, each extension still toggleable in `pi config`. |
| 19 | Plan home | This file, in the repo. |
| 20 | README | "One command is the whole setup" is rewritten: install sets up code/skills/roles, the wizard finishes host-specific bits. |

## Moves into Pibbi

### Extensions (`extensions/`, dir per multi-file extension, flat for single files)

From `~/dotfiles/pi/.pi/agent/extensions/`:

- `auto-continue/` (index, lib, lib.test) — retry after 429/usage reset
- `context-nudge/` (index, lib, lib.test) — 125k/150k budget nudge, `/marathon`
  (**Built:** main's 1.11.0 version wins — `extensions/context-nudge.ts` + `context-nudge-lib.ts`, 100k soft / 175k firm)
- `slim/` + `slim-lib/` (24.8k + 7.7k) — tool-description/rule/bullet trimming, lazy groups
  (**Built:** every shipped group but `lsp`, `dbg` included, is lazy by default (#275); `pibbi-host.json`
  `lazyGroups` sets the lazy set)
- `verify-gate/` (index, lib, lib.test) — review gate on `task_done`, `/verify`
- `handoff.ts`, `rewind.ts`, `queued-messages.ts`, `warning-box.ts`, `wrap-75.ts`
- `slash-arg-hint.ts`, `hide-thinking.ts`, `last-model.ts`, `remote-pi-autoconfig.ts`
- `chrome-defaults.ts` — **Built:** carries no host literals, so nothing moved to `pibbi-host.json`; its defaults are generic.
- `tool-rows/lib.ts` — **deleted, not moved**: it is a flagged copy of Pibbi's `tool-rows-lib.ts`

Stripping required: slim's work-repo hidden-skill list → `pibbi-host.json` `hiddenSkills`; chrome
profile/host literals → `pibbi-host.json` `chrome`; examples naming work projects and hosts
replaced.

### Agents (`agents/`, new)

`Browser.md`, `CorrectnessReviewer.md`, `Diagnoser.md`, `Explore.md`, `Researcher.md`,
`SpecReviewer.md`, `Verifier.md` — registered via `"pi": { "subagents": { "agents": ["./agents"] } }`.
`ext:jev` in their `tools:` lists must come from host config / role, not the literal.
**Built:** the shipped agent files omit `ext:jev`; the personal overlay keeps the jev-enabled copies, which win by name. (Superseded by A5: shipped files list `ext:jev`; the overlays go in the cleanup commit.)

### Prompts (`prompts/`)

`auto-handoff.md`, `autoship.md`, `catch.md`, `kickoff.md`. (**Built:** also `spec-branch.md` and `pibbi-setup.md`, each the entry to its shipped skill.) Stay personal:
`agent-issues.md`, `prod-triage.md`.

### Skills (`skills/`)

`autoship/`, `catch/`, `kickoff/`, `spec-branch/` from `~/dotfiles/agents/.agents/skills/`.
(**Built:** also `auto-handoff/` (see Decision 15) and a new `pibbi-setup/`, which drives the wizard.)
Not moved: `auto-handoff` (duplicate of `productivity/handoff`), `graphify` (deleted),
`agent-issues`, `prod-triage`, `thunderbird-mail`, `local-docker`, `herdr`, `omarchy*`.
(`context7-mcp` now moves — A1: `skills/engineering/context7-mcp/` plus `prompts/context7-mcp.md`.)

### Themes, config, scripts

- `themes/matte-black.json` ships; `omarchy-system.json` stays personal.
- `config/`: defaults for `subagents.json`, `pi-vcc-config.json`, `hermes-memory-config.json`,
  `pi-rtk-optimizer/config.json`, `mcp-adapter.json`; `config/slim-baseline.json`.
  (**Built:** no `pi-rtk-optimizer` default — the package is an opt-in install, not a dependency; see `THIRD-PARTY.md`.)
- `scripts/pibbi-setup` — wizard: LSP binary paths, provider login/keys, per-host provider
  entries, omarchy presence. Writes into `~/.pi/agent`, never commits, never touches auth
  beyond prompting.
- First-load detector in the main extension: missing host bits → tell the user to run
  `/pibbi-setup` (prompt template shipped).

### Dependency re-exports

Exact-pinned in `dependencies`, re-exported in `pi.extensions` through their `node_modules`
entry paths: `@tintinweb/pi-subagents`, `@juicure`-family as listed, i.e. `@juicesharp/rpiv-todo`,
`@sting8k/pi-vcc`, `pi-web-access`, `pi-chrome`, `pi-hermes-memory`, `pi-mcp-adapter`,
`pi-rtk-optimizer`, `pi-typesafe`, `pi-btw`, `remote-pi`. Update `THIRD-PARTY.md` and
`README.md`'s package list; keep each upstream license notice.

## Stays in dotfiles (personal residue)

`anthropic-quota.ts`, `herdr-agent-state.ts`,
`herdr-blocked-bridge.ts`, `extensions/omarchy` symlink,
`themes/omarchy-system.json`, `prompts/agent-issues.md`, `prompts/prod-triage.md`,
`~/.agents/skills/{agent-issues,prod-triage,thunderbird-mail,local-docker,herdr}`,
(`anthropic-account.ts`, `jev.ts`, `pi-opencode-go-rotation`, `context7-mcp` now move — A1–A4.)
`pi-lsp.json`, `mcp-project-approvals.json`, auth/keys/trust/sessions/caches.
New in dotfiles: `pibbi-host.json`.

## Commit sequence (one PR)

1. `feat: absorb the generic local extensions` — moves + `pibbi-host.json` reads + stripped literals + ported tests into `test/` + `npm test` wiring.
2. `feat: ship subagents, prompts, themes and paired skills` — agents + `pi.subagents`, 4 prompts, `matte-black`, `autoship`/`catch`/`kickoff`/`spec-branch`, `APPEND_SYSTEM` folded into core rules.
3. `feat: depend on and re-export the pi packages` — exact pins, `pi.extensions` entries, lockfile, `THIRD-PARTY.md`.
4. `feat: merge-write governed settings and config; doctor drift` — `settings-file.ts` extension, 5 config defaults, `slim-baseline.json`, doctor: drift + loose-local-resource check.
5. `feat: setup wizard and first-load detector; 2.0.0` — wizard, `/pibbi-setup` prompt, README/CHANGELOG rewrite.

## Acceptance gate before merge

`npm test` (existing 8 + ported), `npm run typecheck`, `npm run smoke`, doctor clean on a
fresh config dir, then a live host run with `pi install /home/david/repos/Pibbi.<wt>` and the
migrated dotfiles copies disabled in `pi config`: slim trims, verify-gate fires on `task_done`,
`/verify`, handoff and rewind work, subagent fleet loads all 7 agents, 4 prompts present,
theme applies, wizard detection fires on a cleared host config. Switch role to `designer` and
back. `pi config` shows no dead rows.

## Cleanup commit in dotfiles (after merge)

Delete every migrated file, plus dead ones (`pi/.pi/agent/specs/tool-rows.md`, the `tool-rows`
copy, `slim-baseline.json`; A1: `agents/.agents/skills/context7-mcp/`; A4/A5: `pi/.pi/agent/extensions/jev.ts` and the
jev overlay agents `pi/.pi/agent/agents/{CorrectnessReviewer,SpecReviewer}.md`), rewrite tracked `settings.json` (`packages` → Pibbi 2.0.0 only,
drop per-file `extensions` entries and `extensionChangelogVersions` for deleted files), add
`pibbi-host.json` — host `pibbi-host.json` sets `jev.endpoint` to `https://router.eu.requesty.ai` (the old personal route). Drop the local path package `./vendor/pi-opencode-go-rotation` from
`packages` and delete `pi/.pi/agent/vendor/pi-opencode-go-rotation/` — Pibbi vendors it (A2;
doctor reports a leftover entry as a twin). Delete `pi/.pi/agent/extensions/anthropic-account.ts` (A3; `anthropic-quota.ts`
imports nothing from it) — the shipped one keeps the `anthropic-account` status key, so the `pi-starship.toml` styling stays. Keep machine state. Leave `~/.claude` twin hooks alone (known divergence,
out of scope; they keep working from the dotfiles copies they ship).

slim (#38/A6) part of the cleanup:

- Delete `pi/.pi/agent/extensions/slim.ts`, `pi/.pi/agent/extensions/slim-lib/` (`lib.ts`, `lib.test.ts`),
  `bin/.local/bin/slim-sync`, and the stale state `pi/.pi/agent/slim-baseline.json` (the shipped baseline
  is the only one read). `slim-drift.json` and `slim-sync-attempt.json` stay (machine state).
- `pibbi-host.json` carries the lists slim.ts hardcoded:

  ```json
  {
    "hiddenSkills": ["prod-triage", "agent-issues", "company-suggestions"],
    "hiddenSkillsByPath": [{ "path": "~/repos/work*", "skills": ["thunderbird-cli", "reverse-engineer-anything", "wizard"] }],
    "hiddenSkillsOutside": [{ "paths": ["~/.config", "~/dotfiles"], "skills": ["omarchy*"] }]
  }
  ```

  (a trailing `*` on a path matches every checkout starting so, as slim.ts's `~/repos/work*` did.)
- `PENDING.md` step, since deleting `~/.local/bin/slim-sync` needs a re-stow:

  ```markdown
  ## 2026-12-03: slim lives in Pibbi

  `stow -R -t ~ bin pi` (drops `~/.local/bin/slim-sync`), then `rm -f ~/.pi/agent/slim-baseline.json`;
  `/pibbi doctor` must name no `slim` twin.

  Done on:
  ```

- Measure after: `pi -p --no-session --mode json "reply ok"` in a work checkout, usage `cacheWrite` ~20k
  (unchanged from the dotfiles slim).

## Rollback

Before merge: `pi remove /path` and re-enable the dotfiles copies in `pi config`.
After merge: `git revert` the cleanup commit in dotfiles (files still exist in dotfiles
history), pin Pibbi back to `git:github.com/daveHylde/Pibbi#v1.9.0`.

## Risks accepted

- Double-load window between install and cleanup commit; mitigated by the local-path install
  and `pi config` disabling, not eliminated.
- Exact pins mean upstream fixes arrive only when Pibbi bumps them.
- Agent names are one shared space; local files win over package agents, so a stray local
  agent silently shadows Pibbi's.
- `slim-baseline.json` going stale across upgrades is a silent bug class; doctor must check it.
- `herdr` keeps patched copies in dotfiles; they may drift from Pibbi internals they poke at.
- The vendored `pi-opencode-go-rotation` fork (A2) drifts from upstream until re-synced.
