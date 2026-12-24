### Fixed

- **A session stopped on a usage limit goes on once it runs again (#718).** After an account swap, for example, it stood idle until the old account's reset time, although the next queued message had already reached it. It now counts the limit as lifted as soon as it runs again on that provider, and resumes its stopped subagents; a subagent that hits the limit again makes it wait for your word or tingfinn's reset message. No test covers what the model does: this rests on the session logs of 24 December 2026.
