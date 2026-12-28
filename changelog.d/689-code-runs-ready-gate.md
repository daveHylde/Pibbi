### Fixed

- **CI watch judges a cancelled check only once no run is unfinished (#689).** A run replacing a cancelled one was reported red too early. It is green when the latest run of each workflow passed. Verified by `test/ci-watch.test.ts`.
