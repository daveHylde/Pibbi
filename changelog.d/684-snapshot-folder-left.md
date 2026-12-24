### Fixed

- **A stopped heavy job leaves no copy of your code in the temp folder (#684).** Stopping a job while its code was being packed for the other machine could leave a `heavy-away-…` folder with uncommitted files behind. It is now removed again until it is gone, for at most 5 seconds; a folder still there is then named, so you can delete it. Nothing to do. Verified by `test/heavy-away-stop.test.ts`.
