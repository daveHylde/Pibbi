### Added

- **No PIN prompt waits in a pane you were not told about (#826).** A bash call that sends a herdr pane a command which can ask for a PIN, touch, password or yes is refused, and the agent is sent to the wizard, whose card asks you first. That is `sudo`, `su`, `passwd`, `ykman`, `age-plugin-yubikey`, `ssh-add`, `gh auth login` and `refresh`, decrypting with `sops`, a `read` from the terminal, and a script that does one of these. A `read` fed by a file or a pipe stays allowed, and a word inside an argument, such as a prompt about sudo, is no command.
  Verified by `test/pane-prompt-guard.test.ts`.
- **The wizard checks your YubiKey before it opens a pane (#826).** If the key is not plugged in, or its PIN is blocked, a card says so and the pane opens only once that is put right. Where `ykman` is missing or cannot be read, the step goes on and the agent is told that the key was not checked.
  Verified by `test/wizard.test.ts`.

### Changed

- **The agent can read why a step in a wizard's pane failed (#826).** What an interactive script writes to stderr now also goes to the stage log and the result, so you need not copy it. What you type and what the script prints on stdout are still never logged.
  Verified by `test/wizard-step.test.ts` and `test/wizard.test.ts`.
