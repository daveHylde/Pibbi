### Added

- **A background command that is stopped wakes its session (#761).** A command left running in the background and stopped at its cap, such as a dev server that outgrows its memory, sends its session one message with the command and the limit it reached: an idle session starts a turn on it, a working one reads it at its next step. A finished subagent reads it when it is resumed, without a turn of its own; its parent is not told. Nothing to do. Verified by `test/command-cap.test.ts`.
