### Changed

- **Sessions load fewer rules (#787).** Rules about parts that are gone, rules said twice and check details that the README
  holds are out of the core rules, `AGENTS.md`, the glossary, `/implement`, `/implement-spec` and the `auto-handoff` skill.
  One short rule is new: no `git stash` in a worktree, since all worktrees of a repo share one stash (#554). The `heavy`
  rule names runners that still need it typed in front, such as `make` and `gradlew`. The finished plan
  `docs/specs/pibbi-2.0.md` is deleted, and the rule to leave `model:` and `thinking:` unset in copied agent definitions
  is dropped.
