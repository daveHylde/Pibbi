### Changed

- **After your Go, a wizard's script asks no more yes or no (#827).** The script no longer stops to ask "Continue?": the agent runs it with its `--yes` flag, or adds one first. What needs a real choice is settled before the card. A change to production, or one that cannot be undone, still gets a Go of its own, on a card. Nothing to do.
  Verified by reading the skill top to bottom: a rule, no code.
