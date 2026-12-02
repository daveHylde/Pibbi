# Pibbi

Opinionated distribution of the [Pi coding agent](https://pi.dev): behavioral
rules, curated skills, LSP/DAP packages, a dependency doctor, and subagent
model policy — shipped as one installable Pi package.

```bash
pi install git:github.com/daveHylde/Pibbi
```

Provider-agnostic: Pibbi has no opinion about which model, provider or web
search you use, and ships no secrets.

Work in progress — see issue #1 for the spec.

## Core rules

Pi packages cannot ship an `AGENTS.md`, so Pibbi's rules ship as an extension
(`extensions/core-rules.ts`) that appends one system-prompt section per rule on
every run. Sections are mutated, not the whole prompt, so Pi patches only what
changed and the prompt cache survives — and turning one rule off costs one
section, not all of them.

Exactly these five rules ship:

| Id | Section tag | Rule |
| --- | --- | --- |
| `worktree-changes` | `pibbi_worktree_changes` | Change repos only in a worktree on its own branch; never edit, commit or push the primary checkout, and leave its branch and state alone. |
| `process-waits` | `pibbi_process_waits` | Wait only on processes you started — capture the PID at launch and `wait $pid`; never `pgrep -f`/`pkill -f` a pattern, since other sessions share the machine. |
| `user-input` | `pibbi_user_input` | Route all user input through the ask-user tool, batched into one self-contained call, never prose; with no user present, take the recommended option and report it. |
| `output-style` | `pibbi_output_style` | Report in sitrep style: answer first, then telegraphic facts; at most three status-marked lines, no routine passes, file lists or recaps. |
| `subagent-dispatch` | `pibbi_subagent_dispatch` | Dispatch subagents with no model override — they inherit the session's provider, model and thinking level; never pin provider tiers (haiku/sonnet/opus) or literal model names. |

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
  (`AGENTS.md`, `CLAUDE.md`, …) already carries one of its marker phrases, so
  your own copy of a rule is not injected on top of it. Set `false` to always
  inject Pibbi's wording.

A malformed value is ignored with its default, so a bad config never breaks a
session.

Pibbi deliberately does not ship an `AGENTS.md` and never writes to yours:
updates ship freshly through the package, your edits stay yours.
