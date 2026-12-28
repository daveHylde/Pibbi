### Fixed

- **Gitea auto-merges no longer leave dependent issues open (#736).** Scheduled merge messages name every closing issue in dependency order, and refuse to schedule when that order cannot be read or computed; the moving-head test waits for the new head and mergeability. Verified by `test/forge-pr.test.ts`.
