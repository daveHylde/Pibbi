# RESUME: spec #565, dropped work stops its session

- Issue: https://github.com/daveHylde/Pibbi/issues/565 (a lone ticket, its own spec)
- Worktree: /home/david/repos/Pibbi.spec-565-dropped-work-stops-session
- Session: spec565-owner, reports to herr-nilsson-pibbi

## Design

The dispatcher finds the sessions whose issue (or, closed in the last hour, a sub-issue of it) was closed as not planned,
each round and every 60 s between rounds, and sends each one mail, once:
`from dispatcher: urgent: withdraw all: #n was closed as not planned` and an `instruction:` to stop.
`withdraw all: <reason>` is new, from code only: mail.sh records every question of the receiver as withdrawn, the inbox
closes every open card, with an id or not, and the wizard is held, with an id or not.

## State

- In progress: #565 (implementer started)

## Next

Implementer done -> draft PR -> verify_gate -> ready gate.
