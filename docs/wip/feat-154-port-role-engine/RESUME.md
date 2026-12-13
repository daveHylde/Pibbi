# #154: Port Jobbi's role engine into Pibbi

Issue: https://github.com/daveHylde/Pibbi/issues/154 (read it first; it lists every feature to carry over).
Blocks: https://github.com/WeAreWorkadvisor/Jobbi/issues/2529 (Jobbi drops its copy afterwards).

## State
- Worktree `~/repos/Pibbi.feat-154-port-role-engine` on `feat-154-port-role-engine`, nothing implemented yet.
- Decision (user): move Jobbi's engine as-is and make it Pibbi's only role system; don't reimplement.

## Sources
- Jobbi engine: `~/repos/jobbi/.pi/extensions/roles.ts` (commands L340-366, role parsing L222-255,
  sticky state L282-301, session pin L140-156, prompt/section/context filtering L486-521,
  tool filtering L318-331, `role_session` + floor L84-127/L368-439, self-check L779-900).
- Jobbi roles: `~/repos/jobbi/.pi/roles/{designer,developer}.md` (format examples).
- Pibbi current: `extensions/roles.ts`, `extensions/role-config.ts` (presets L86-116), README "Roles" (~L236-300),
  `test/role.test.ts`, `extensions/profiles.ts` (model/thinking live there today).

## Decisions (user, 2026-12-12)
- `/pibbi role` dropped; `/role`, `/role <name>`, `/role list`, `/role-session` are the commands (CHANGELOG).
- Roles are files at three levels: package `roles/*.md` (presets) < `~/.pi/agent/roles/*.md` < `<repo>/.pi/roles/*.md`;
  same name replaces whole file, no field merge. `pibbi.roles.<name>` settings dropped (CHANGELOG: how to move to a file).
- Precedence: handoff carry > session pin > sticky `~/.pi/agent/role-state.json` > repo `default: true` role > `developer`.
  Self-check fails on >1 default.
- `pibbi.role` in agent settings: one-time migration into role-state.json (then key removed); onboarding writes role-state.json.
- Extra frontmatter keys `rules`, `extensions`, `prompts` with Pibbi pattern syntax (`!x`, omitted=all, empty=none).
  `skills:` takes names and `suite:<name>`; always filters Pibbi-owned skills; other skills only under `context: minimal`.
- `/role-session` carried model wins over profile for that session; thinking = max(profile, role thinkingLevel, floor);
  otherwise role `thinkingLevel` overrides profile thinking. All tool removal (incl. lsp/dap/jev toggles) via
  `setActiveTools`. Floor messages translated to neutral English (no "David").

## Next step
Implemented and committed (49946a9 engine+docs, 55e7f1e smoke). npm test 537/537, typecheck clean, smoke ALL PASS.
Remaining: review the diff, ship (verify gate, push, PR closing #154), then Jobbi #2529 drops its copy.
