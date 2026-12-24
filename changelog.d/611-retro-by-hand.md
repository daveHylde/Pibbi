### Added

- **`/retro` by hand gives the same review of the setup (#611).** `/retro` and `/retro all` now start with the setup report (of the repo, or of every covered repo) and a close reading of the next area, and card what they find with the notes, ranked by expected gain. `/retro note` does neither. The automatic retro and `/retro` share the areas' turn, so neither reads the other's again that week. Nothing to do. Verified by `test/retro-cards.test.ts`.
