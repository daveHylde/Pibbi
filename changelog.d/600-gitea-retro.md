### Changed

- **Retro notes work in a repository on Gitea (#600).** `/retro` and the automatic retro file, find and update notes there through `forge`, and a note about another repository goes to that repository's own forge. A yes on Gitea sets the picked Priority as a `priority:<value>` label. A forge that does not answer is said, and what was offered from it is kept. Verified by `test/forge-retro.test.ts` against a throwaway Gitea, and `test/retro-notes.test.ts`.
