# RESUME — spec/326-everything-runs-on-opus

- Spec: https://github.com/daveHylde/Pibbi/issues/326 (lone ticket = spec)
- Integration worktree: ~/repos/Pibbi.spec-326-everything-runs-on-opus
- Owner: spec326-owner, reports to lille-gubben-jobbi (herr-nilsson mail.sh)
- Tickets: #326 — merged into integration (d9f2246)
- Design: core rule names cheap/standard/strong tiers and renders the active profile's declared tiers; lille-gubben/herr-nilsson start sessions with `-- --model <standard tier>`; profiles skip session_start apply when pi was started with --model.
- Next: verify_gate, PR ready, mail ready. After merge (decided A by David): cp ~/.pi/agent/settings.json{,.bak-326}; set pibbi.profile="bridge" {provider claude-bridge, model claude-opus-5-5, tiers cheap haiku-5-5, standard sonnet-5-5}; jq .; mail diff with cleaned.
- Open: always-on rule cap raised 4760→5080 B (note in PR).
