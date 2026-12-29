### Fixed

- **Loading tools mid-session no longer breaks an Anthropic session (#834).** With Pi's own Anthropic
  provider, a system prompt update that held only the tool list was slimmed to an empty text, and
  every later message failed with `400 system text blocks must contain non-whitespace text`. The
  update now keeps a short line, and a session already stuck works again after the update and a
  `/reload`. Sessions on the claude-bridge were never affected.
  Verified by `test/slim-compose.test.ts`.
