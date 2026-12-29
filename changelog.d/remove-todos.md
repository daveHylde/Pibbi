### Removed

- **Agents have no todos any more.** Half the sessions that used them ended with open items, also for work long done: the list stood on your screen, but the agent saw it only when it asked, and compaction took it out of its view. The `todo` tool, its `enable_tools` group and the rule to use it are gone for the model, and an old session no longer shows the list it had. A wizard still shows its steps the same way; its own code keeps them up to date. A `todo` in `lazyGroups` in `pibbi-host.json` is ignored. Verified by `test/slim-lean.test.ts` and `test/wizard.test.ts`.
