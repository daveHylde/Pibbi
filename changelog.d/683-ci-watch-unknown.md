### Fixed

- **A failed forge call no longer reads as red CI (#683).** `ci-watch.sh` mails
  `ci #<pr>: unknown (exit 75): <error>` when a forge call fails (a rate limit, a lookup, a
  listing that keeps failing), retrying a failed watch for about a minute first, and
  `unknown (exit 124)` when the checks have not settled after 30 minutes. `red (exit 1)` now
  means a check failed or was cancelled, in `--wait` too. Nothing to do. Verified by
  `test/ci-watch.test.ts`.
