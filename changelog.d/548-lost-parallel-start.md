### Fixed

- **A dispatcher test no longer fails at random on the newest Ubuntu (#548).** Only the test was at fault: its stand-in for herdr could give two parallel starts the same pane, because the `mkdir` there can report success to both. The dispatcher is unchanged and was right to report the failed start. Nothing to do. Verified by `test/dispatch.test.ts`.
