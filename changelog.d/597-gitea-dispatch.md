### Added

- **herr-nilsson hands out work from a Gitea repo (#597).** Its dispatcher reads tickets, blockers, PRs and Priority there through `forge`, and the daily Priority card saves the choices as `priority:<value>` labels. No issue needs adding to a board. tingfinn itself does not show a Gitea repo yet (#598, #599). Verified by `test/forge-dispatch.test.ts`.
