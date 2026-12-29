### Fixed
- **A small test no longer waits in the `heavy` line as if it were the full suite.** A command `heavy` has not seen before now gets the usual size of its kind; it used to get the size of the largest of the last ten. A command with runs of its own keeps what they say, failed ones too. Verified by `test/heavy-size.test.ts`.
