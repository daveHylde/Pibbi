### Changed

- **Sessions run every test and build through `heavy` (#646, spec #640).** The `process-waits` core rule now says so where `heavy` is on `PATH`, however small the run; lint, formatting and type checks run directly. The README explains job sizes, the machine's room, `--size` and where a machine's numbers are. The always-on rule limit went from 6000 B to 6200 B. Nothing to do.
