### Changed

- **A wizard asks for one Go, not a yes at every step (#827).** After your Go, the script it starts no longer stops to ask "Continue?": the agent runs it with its `--yes` flag, or adds one first. What needs a real choice is settled before the card. A change to production, or one that cannot be undone, still gets its one Go. Nothing to do.
  Verified by reading the skill top to bottom: a rule, no code.
