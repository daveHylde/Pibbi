### Added

- **tingfinn's Priority board shows a Gitea repo (#599).** Every open issue is on it, under its `priority:<level>` label, with a spec's tickets under the spec, the done count and the same marks as on GitHub; `snapshot` gives the same text for the same work. Verified against a throwaway Gitea by `test/forge-tingfinn.test.ts`.

### Fixed

- **tingfinn shows why a PR waits in a Gitea repo's merge order (#599).** It read the merge train's notes from another folder than the train writes them to, so it could report the waiting session as idle.
