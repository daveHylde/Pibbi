### Fixed

- **Mail no longer disappears into a dead mailbox (#711).** A mailbox whose pane is gone no
  longer keeps mail from the live session of that name, here or on another machine; a
  session's mail then ends with a line saying where it went. With no live session, `mail.sh
  send` exits 6, and the merge train tells herr-nilsson instead. A restarting session's
  mailbox keeps its mail.
  Verified by `test/mail-across-machines.test.ts` and `test/merge-train.test.ts`.
