# Changelog fragments

Each change writes its changelog entry as its own file here, not in `CHANGELOG.md`, so two
pull requests never edit the same lines.

**File name:** `<issue>-<slug>.md`, for example `526-changelog-fragments.md`.

**Format:** one or more `### Added`, `### Changed`, `### Fixed` (or other `### `) headings,
each with bullets that open with a bold title. A breaking change puts `**Breaking:**` before
the title. No text above the first heading, no blank line between bullets, and no title that
another fragment or `## [Unreleased]` already has. Write for a user reading "Extension
Updates": what changed in behaviour, what they now have to do (usually nothing), and how it
was verified.

```markdown
### Fixed

- **A restart no longer loses the draft (#123).** What changed, in the user's words.
  Verified by `test/draft.test.ts`.
```

`scripts/changelog-verified.ts`, part of `npm run check:diff`, checks them; this README is
not a fragment. A release joins them into `CHANGELOG.md` and deletes them:
`node --experimental-strip-types scripts/changelog-join.ts <version> [YYYY-MM-DD]` (see
[`docs/RELEASE.md`](../docs/RELEASE.md)).
