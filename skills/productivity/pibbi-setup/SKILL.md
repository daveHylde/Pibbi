---
name: pibbi-setup
description: Set up this machine after installing Pibbi — host config, language-server paths, provider login, and the local resources no package ships. Use after `pi install`, on a new machine, or when the first-load notice says this host has not run the setup wizard.
---

`pi install` gives a machine Pibbi's code, skills, agents, roles and themes. It cannot know where your language servers live, which provider you pay for, or which of your local skills are noise. This skill finishes that half.

1. **Locate the package.** `pi list` names the Pibbi checkout; `${PI_PIBBI_DIR:-}` may already point at it. `scripts/pibbi-setup` lives at its root.
2. **Report before acting.** Run `scripts/pibbi-setup --check`; it exits 1 and lists what is missing. Say what the job is in a few lines.
3. **Run the wizard.** `scripts/pibbi-setup`. It asks before every write — `pibbi-host.json`, an optional `pi-lsp.json`, jev's Requesty endpoint (skippable; the tool stays off until `REQUESTY_API_KEY` is set), a setup marker — and never touches `auth.json`, `trust.json`, sessions or caches. Answer nothing for the user.
4. **Walk the leftovers it cannot do.** `/pibbi doctor` probes and installs the LSP/DAP dependencies after consent; `/login` and `/model` are the user's own steps, and Pibbi never stores credentials.
5. **Close.** Re-run `scripts/pibbi-setup --check` and report the outcome in three lines or fewer, then name the one thing the user must still do by hand.
