### Changed

- **Compaction uses transparent-compact-pi 0.16.5 instead of pi-vcc.** It keeps conversation text
  verbatim while pruning thinking and most tool output; `context_lookup` and `context_expand`
  replace `vcc_recall` for recovering earlier details. The 150k threshold, footer and `/marathon`
  behavior stay unchanged. Verified by `test/host-setup.test.ts`, `test/slim-lean.test.ts`,
  `npm run typecheck` and `npm run smoke`.
