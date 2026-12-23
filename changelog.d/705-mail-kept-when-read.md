### Fixed

- **Mail between sessions is no longer lost when the output is cut off (#705).** A question
  that `mail.sh send` holds back because of unread mail now leaves that mail unread, and its
  last line gives the command that reads it. The ready gate does the same. Mail read with
  `take`, `wait` or the Stop hook is kept in the mailbox's `read/` folder, the newest 200.
  Verified by `test/mail-ids.test.ts` and `test/ready-gate.cases.sh`.
