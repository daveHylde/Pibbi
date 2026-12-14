# AGENTS.md — Pibbi

- **Checks.** `bun run typecheck && bun run test` (the verify gate's `check` in `.pi/settings.json`).
- **After a merge**, the running Pibbi is the install under `~/.pi/agent/git/`, not this checkout: run `pi update --extensions` before relying on the change, then test it in a fresh session: a running session keeps the rules and prompts it loaded.
- **Stale claims.** A change fixes every claim it makes wrong, in the same change: code comments, READMEs and `docs/`, test titles, skill and prompt text, vendored docs and their `THIRD-PARTY.md` patch notes, and CHANGELOG `Verified by` lines. Before the verify gate, re-read every doc the change edits top to bottom, and search the docs naming them for the old behaviour itself, not only its phrasing: a grep finds only the words you guessed (for a delivery change, every word for timing: "later turn", "next turn", "a turn or two").
