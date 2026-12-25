### Fixed

- **A held heavy slot is no longer read as free on btrfs (#778).** `stat` and `/proc/locks` name a btrfs file's device differently; the device now comes from the mount. Verified by `test/slots.test.ts`, `test/room.test.ts` and `test/line-fits.test.ts` with `TMPDIR` on btrfs.
