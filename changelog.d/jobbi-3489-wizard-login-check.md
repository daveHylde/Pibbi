### Changed

- **A wizard is offered only when its logins exist.** Before asking you for a step, the agent checks that every login client, secret name and permission it uses exists in the environment it runs in. If one is missing and the wizard does not create it, the issue is marked as blocked by the ticket that creates it, and you are not asked yet. You have nothing to do. Verified by reading: this is a rule in the wizard skill, with no code.
