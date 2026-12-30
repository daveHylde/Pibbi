### Changed

- **No memory pass at quit.** pi-hermes-memory asked a model for memories at every quit after six
  prompts and held the terminal for up to 10 seconds. The shipped config now sets
  `flushOnShutdown: false`; set it to `true` in `hermes-memory-config.json` to get it back.
  Memories are still saved during the session and before a compaction. Verified by timing a real quit.

### Fixed

- **Quitting no longer waits 2 seconds for Chrome.** pi-chrome's tab cleanup now runs only in a
  process that has sent Chrome a command. Verified by `test/chrome-defaults.test.ts`.
- **ctrl+enter no longer loses the message or stops the turn for nothing.** The message stays in the
  queue box until the running turn has stopped, instead of jumping to the editor. A second press, or
  one with nothing to send, leaves the turn running, and one that comes right after Enter waits for
  that message. ↑ takes the message back while it waits. Verified by `test/queued-messages.test.ts`.
