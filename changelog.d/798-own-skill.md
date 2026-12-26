### Added

- **`/own <goal>`: one session takes a goal and carries it to the end (#798).** Write what you want in your own words. The session finds or writes the issue, builds it the way `/implement-spec` does, gets the PR green, and after the merge installs it, cleans up and closes the issues. It stops with a question card before every merge, before anything in production, and for choices only you can make, so its tab shows as blocked in herdr when it is your turn. Verified by `test/provider-agnostic.test.ts` and trial runs in fresh sessions.
