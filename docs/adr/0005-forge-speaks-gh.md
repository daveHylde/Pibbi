# `forge` speaks `gh`'s language and passes GitHub through untouched

Pibbi's tools called `gh`, so they only worked on GitHub. They now call one command, `forge`, which takes the part of `gh`'s commands, options and JSON field names that Pibbi uses. In a GitHub repo it starts `gh` with the same arguments, input, output and exit code; only a Gitea repo is translated. So moving a caller is mostly a change of name, its GitHub behaviour cannot drift, and agents keep one set of commands they already know.

## Considered Options

- **A new interface over both forges.** Cleaner to implement twice, but every caller, instruction text and test would be rewritten, and GitHub, where nothing was wrong, could break.
- **A second code path in each caller.** Every script and prompt would have to know both forges.

## Consequences

- `gh`'s shape is Pibbi's interface, also where Gitea's own differs (draft, Priority, sub-issues).
- On Gitea a command, option or field that is not covered fails and names itself, never a partial answer. What a caller starts to need is added then.
- Since #688 `forge` answers the most repeated reads on GitHub over REST, in `gh`'s words (`scripts/lib/forge-rest.ts`): `gh` asks GraphQL, whose hourly quota every session of a user shares and used up. That code can drift from `gh`, so it covers only fields REST has, and any other call still passes through untouched.
- What GitHub only offers through GraphQL gets a named command with the same answer on both.
- The command is called `forge`, though Foundry and Atlassian ship one of the same name: neither is used here, and Pibbi's sessions and texts already call it. A script outside a session finds it through a link in `~/.local/bin`, which `pibbi-setup` offers and never puts over a `forge` it did not make.
