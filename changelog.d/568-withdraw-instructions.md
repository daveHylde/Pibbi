### Added

- **An instruction can be withdrawn (#568).** Its sender mails `withdraw i<n>: <reason>`, as for a question. An
  instruction the receiver has not read is cut from its mail and nothing is sent; otherwise the receiver gets the
  withdrawal, and then does not start it, stops it if under way and reports what is done. Resending it is refused.
  Sessions already running learn the receiver's rule only once restarted. Verified by `test/mail-ids.test.ts` and
  `test/nilsson-inbox.test.ts`.
