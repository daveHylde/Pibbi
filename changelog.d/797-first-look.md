### Fixed

- **What a command writes to `/tmp` in its first moments counts against it (#797).** The watch
  first looked when the command already ran, so a quick write before that look was taken for
  something that was there before, and the command was not stopped. It now looks right before the
  launch. Verified by `test/command-cap.test.ts`.
