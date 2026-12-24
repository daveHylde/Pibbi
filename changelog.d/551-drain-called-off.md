### Fixed

- **A drain called off while its mark is refreshed stays called off (#551).** `restart.sh --drain` could fail with
  `cannot write` instead of saying the drain was called off, or the refresh could bring the removed mark back. Both
  writers of the mark now write into the existing file and never create it. Verified by `test/restart.test.ts` and
  `test/drain.test.ts`.
