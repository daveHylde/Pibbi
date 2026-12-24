### Fixed

- **The board finds a PIN or password prompt beside a working session (#740).** A password,
  passphrase, PIN, one-time code or "press Enter" prompt at the end of a pane's screen now
  counts as open, on every machine, also when `sudo`, a helper or the pane's own shell asks.
  Beside a session it is listed under Waiting on you by itself and herr-nilsson is mailed; the
  screen's text is never copied, and a failed herdr read leaves the row as it was. Sessions are
  told to open such a step through a wizard or a card, and herr-nilsson to name to you only what
  is on Waiting on you. Verified by the Go tests in `tingfinn/internal/nilsson` and
  `tingfinn/internal/dash`.
