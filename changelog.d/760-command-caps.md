### Added

- **A bash command that runs away is stopped, and its session is told (#760).** Each command of the bash tool, in the main session and every subagent, runs in a systemd user scope with a cap of 2048 processes and threads, 12 GB of memory and 2 GB of swap. At the cap everything it started is stopped and the result names the limit; when the machine ran out of memory, it says that instead. Aborting or timing out a command now also ends processes that had left its process group. Without a user systemd, commands run as before. Nothing to do. Verified by `test/command-cap.test.ts`.
