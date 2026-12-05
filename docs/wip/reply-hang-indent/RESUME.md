# RESUME — reply-hang-indent (Pibbi)

## Request
User: "fix indention" in assistant replies. Screenshot: /tmp/pibbi-hang-indent.png.
Under a status-mark line (✔/ℹ/✘/➜ icon + bold head), the wrapped continuation of the head
("fix of 3 Dec.") and the detail lines ("- Ghostty doesn't…") render ~4 cells right of the
head text. They should start in the head text's column (icon column + 3 cells). The ➜ list
lines ("1. …") look right.

## Done before this branch (merged, installed)
- PR #62 (8467af8): claude-bridge "rate limit warning N% used" toast off by default.
- PR #63 (c344e42): running-row icons bounce at full size; working indicator = 3 bouncing dots.
- Installed via `pi update --extensions` (checkout at c344e42). Dotfiles: Ghostty
  font-codepoint-map extended + config reloaded (`kill -USR2 <ghostty pid>`).
- Old worktrees `~/repos/Pibbi.drop-rate-limit-warning`, `~/repos/Pibbi.activity-bounce` still
  exist (merged; removal not authorized yet — ask).

## Findings so far
- Pipeline: `extensions/status-icons.ts` `transformStatusMarks` (mark line →
  `${STATUS_ICONS[m]}  **head**…`, two spaces; detail lines → `styleDetail` = `MARK_HANG` (3
  spaces) + DIM) → `extensions/wrap-75.ts` `wrap` (hang = MARK_HANG) → pi-tui Markdown →
  `extensions/tool-rows-lib.ts` `placeReply` (moves lines into icon column + center).
- Probe (status→wrap→pi-tui Markdown, identity theme) gives correctly aligned output: head
  `icon␠nbsp text`, continuation `␠␠␠text`. So the extra indent is added after pi-tui, in
  `placeReply`, or by the real theme's escapes.
- Suspect: `placeReply` sets `marked` only when `STATUS_ICON` regex
  (`tool-rows-lib.ts` ~line 201: `…\x1b\[3\dm[PUA]\x1b\[39m  `) matches the head body.
  The real render may close the icon with `\x1b[0m` (herdr snapshot showed
  `\U000f02fc\x1b[0m \xa0`) or the pi theme wraps differently, so `marked` stays false and
  continuation lines get `" ".repeat(ICON_COL)` + their own 3-space hang → 3 cells too far
  (head line itself still lands right because… verify). Also `wrap-75.ts` `PREFIX` still
  expects `\x1b[39m  ` after the icon while status-icons now emits two plain spaces
  (only matters if wrap runs after status-icons — check transformer order).

## Next step
1. Reproduce with the real pi theme in a test (`test/status-icons.test.ts` /
   `test/tool-rows.test.ts` have pipeline helpers): render a mark line + wrapped head + detail
   lines through status-icons → wrap → Markdown (real theme) → placeReply; assert the
   continuation and detail lines start at the head text's column. Red first (tdd).
2. Fix the root cause in shared code (likely loosen `STATUS_ICON`/`PREFIX` to accept either
   reset and the two-space form), green, `npm test && npm run typecheck && npm run smoke`.
3. verify_gate, then ship only if the user asks (they said "autoship" for the last batch).

## Open decisions
None yet.
