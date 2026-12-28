### Changed

- **Safety rules move from one machine's agent memory into the core rules (#787).** Sessions and subagents are told never
  to print an env file or a process environment, `rm -rf` a path from a variable that may be empty, point a test script
  at real paths, start a privileged container on the host, or hold a heavy slot with `sleep`. Nothing to do.
