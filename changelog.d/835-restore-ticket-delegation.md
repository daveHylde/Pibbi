### Fixed

- **Ticket implementation delegates to `Implementer` again (#835).** The main-thread rule now makes main orchestrate and sends each ticket to one fresh `Implementer` subagent, matching the dispatch rule and README; general-purpose subagents remain limited to small mechanical writes. Verified by `node --experimental-strip-types --test test/core-rules.test.ts` and `node --experimental-strip-types smoke.ts`.
