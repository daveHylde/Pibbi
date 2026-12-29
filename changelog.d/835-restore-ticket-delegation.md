### Fixed

- **Ticket implementation delegates to `Implementer` again (#835).** The main-thread rule keeps spec overview and goal in main and sends each ticket to one fresh `Implementer` subagent; session scope is one spec or one ticket, and general-purpose subagents remain limited to small mechanical writes. Verified by `node --experimental-strip-types --test test/core-rules.test.ts` and `node --experimental-strip-types smoke.ts`.
