# Changelog

## [0.2.0] - 2026-12-02

### New Features

- **Core rules:** `extensions/core-rules.ts` appends Pibbi's five curated rule sections to the system prompt every run — worktree-only repo changes, wait-only-on-own-PIDs, ask-user for all user input, sitrep output style, and no model override on subagent dispatch. Sections are mutated through `before_agent_start`, so Pi patches only what changed and the prompt cache survives.
- **Per-rule config:** `pibbi.coreRules` in Pi settings disables individual sections (`disabled`), all of them (`enabled`), or the overlap check (`dedup`). By default a section is skipped when your own `AGENTS.md` already carries its rule, so Pibbi never duplicates your wording.
- **README:** documents exactly which five rules ship and how to switch each one off.

### Improvements

- **Load smoke asserts behaviour:** the smoke now runs pi against a local stub provider (no model, no network) and checks that every rule section reaches the built system prompt, that a disabled section drops while the rest survive, and that an overlapping `AGENTS.md` leaves exactly one copy of the rule.

## [0.1.0] - 2026-12-02

### New Features

- **Package skeleton:** Pibbi installs as a native Pi package (`pi install git:github.com/daveHylde/Pibbi`) with conventional resource directories (`extensions/`, `skills/`, `prompts/`, `themes/`) and no resources yet.
- **Load smoke CI:** CI runs a package-load smoke on every push — once against the pinned upstream pi release and once against the latest — so an upstream release that breaks the manifest is caught immediately.
