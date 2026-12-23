# Spec 526: changelog fragments

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/526
- Integration worktree: /home/david/repos/Pibbi.spec-526-changelog-fragments
- Owner: spec526-owner, reports to herr-nilsson-pibbi

## State

- In progress: #526 (implementer started, branch 526-changelog-fragments)

## Design

Chosen over a union merge in the merge train: that still pushes a merge commit and costs a CI round.

- One file per change, `changelog.d/<issue>-<slug>.md`: `### Added|Changed|Fixed|...` headings with the same bullets `## [Unreleased]` uses today.
- `scripts/changelog-join.ts <version> [YYYY-MM-DD]` moves the present `[Unreleased]` content and every fragment into a new `## [<version>] - <date>` section, grouped by heading, leaves an empty `## [Unreleased]`, and deletes the fragments. It refuses, changing nothing: a malformed version, a version already present, a malformed fragment, a repeated entry title.
- `scripts/changelog-verified.ts` applies its checks (Verified by, blank lines, repeated titles) to fragments too, and fails a new entry title added straight to `[Unreleased]`, naming `changelog.d/`. Correcting an entry already there stays allowed.
- Existing Unreleased entries stay where they are until the next release.

## Next step

Merge the ticket branch, push, draft PR, verify_gate, CI, ready gate. Delete this file in the finishing commit.
