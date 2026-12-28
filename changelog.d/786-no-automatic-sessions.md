### Changed

- **Breaking: Holding work back is done on GitHub (#786).** Holds, pause and merge order are gone: keep an item back with
  the `on-hold` label or a blocked-by dependency, and keep an unfinished PR a draft. The machine file's `spec`, `agent`
  and `unfinishedSpecs` numbers are no longer read, so you can delete them.
