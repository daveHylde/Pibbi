### Fixed
- **A small test no longer waits in the `heavy` line as if it were the full suite.** A command `heavy` has not seen before now gets the usual size of its kind; it used to get the size of the largest of the last ten. A command with records of its own is sized as before. Verified by `test/heavy-size.test.ts`.
