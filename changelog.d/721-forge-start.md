### Fixed

- **`forge` starts faster, so the merge train and the ready gate do too (#721).** Each call stripped the types from all its files again, which took about half of its time, and the merge train's tests make 1,700 calls. The result is now kept in `~/.cache/pibbi/forge`. Verified by `test/forge-gh.test.ts`.
