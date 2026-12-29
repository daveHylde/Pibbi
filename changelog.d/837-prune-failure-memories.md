### Added

- **`/pibbi prune` finds repeated and outdated failure memories (#837).** The dry run shows groups of near-identical entries, and entries that cite a closed issue or a merged pull request, each with an id. Only `/pibbi prune --apply <id>...` drops them; a plain `--apply` does what it did before. Verified by `test/prune.test.ts` on made-up entries.
