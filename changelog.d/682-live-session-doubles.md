### Fixed

- **The dispatcher no longer starts a second session beside a live one that herdr lost the name of (#682).** A session whose running process has published its name (`pibbi/sessions/<pid>.json`) counts as alive: not restarted, dropped, started as new work or listed as about to start, also after a reboot or a restart that gave up. A pi that has not published yet right after a reboot is still not seen. Verified by `test/dispatch.test.ts`.
- **A newer spec PR held by an adopted session is no longer taken as the spec session's own (#532).** The session keeps its own PR, so the merge train still mails the adopted session about its one. Verified by `test/dispatch.test.ts`.
