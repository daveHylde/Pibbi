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

## Next step
Plan with `tdd`: settle how Pibbi presets map into the `.pi/roles/*.md` format and how `/pibbi role` +
`pibbi.role` migrate (alias or remove, CHANGELOG note). Then port slice by slice, tests first.

## Open decisions
- Keep `/pibbi role` as alias of `/role`, or drop it?
- Where Pibbi's built-in presets live (shipped `roles/*.md` in the package vs. settings).
- Default role when a repo declares none (Pibbi: `developer`).
