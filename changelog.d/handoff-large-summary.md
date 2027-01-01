### Added

- **A session whose compaction summary has grown too large hands off by itself.** The summary grows
  with each compaction, until a session compacts nearly every turn. When a compaction leaves it over
  65,000 characters, the agent is now told to finish its step, write the state and switch to a clean
  session, without asking you. Not with `/marathon` on, nor in subagents. An agent you told to stay is
  compacted again only after 25k more context. If you set `transparentCompact.maxSummaryChars`, keep
  it above 65,000. Verified by `test/context-nudge.test.ts`.
