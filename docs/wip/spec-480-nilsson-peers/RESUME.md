# Spec #480: herr-nilssons know their peers

Spec: https://github.com/daveHylde/Pibbi/issues/480 (tickets #456, #459; #480's own work is parts A and C below).
Worktree: `~/repos/Pibbi.spec-480-nilsson-peers`, branch `spec/480-nilsson-peers`. Owner agent: `spec480-owner`.

Kickoff line, verbatim: `480 — started by the dispatcher for herr-nilsson-pibbi: first read the standing orders in /home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md if it exists (its rules bind you; read it again before you queue a merge), then run /home/david/dotfiles/pi/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh claim spec480-owner, your inbox; you report to herr-nilsson-pibbi with that mail.sh send herr-nilsson-pibbi from spec480-owner: …`

## State

- In progress: #480 part A (mail across machines)
- Done: #456 part B (peers.sh, one repo one herr-nilsson)
- Done: #480 part C (peers told, wizard hold, org chart)
- Done: #459 part D (never move the focus)

SKILL.md is at 15.9 of 16.4 KB (test limit): trim when merging main.
Next: merge each part in, then C, then full check through `heavy`, verify_gate (hold a heavy slot), ready gate.
#499 (PR #521) rewrites `mail.sh` and `mail.md`: keep part A's edit small. Whoever lands second merges main in.

## Design

Files sit in `skills/pibbi/herr-nilsson/` unless named otherwise. Machines come from
`herdr machine list --json` (`.enabled`, `.label` for `herdr --machine <label>`, `.target` for ssh). `mail_there` in
`rollout.sh` already mails across machines: same ssh options, name check and stdin transport.

**A. mail.sh reaches other machines.** `send <to>`: when `<to>` is not a live agent here (`herdr agent list`) and is
live on an enabled machine, run that machine's own `mail.sh send` over ssh, text on stdin, its path the installed Pibbi
as in `mail_there`. An env variable marks the remote call so that it never forwards again. Else as today: local
mailbox, else prompt. A stale local mailbox does not catch mail for an agent that lives elsewhere; an agent that lives
nowhere (restarting) still gets it in the local box. `ci-*` boxes skip the lookup. An unreachable machine is skipped
with a short timeout; a failed remote send exits non-zero and says so. Put it in one function. `mail_there` then uses
it if that makes rollout.sh shorter without changing what it does.

**B. peers.sh (#456).** Each herr-nilsson keeps `<agent dir>/herr-nilsson/<its agent name>.repos`, one `owner/name` a
line, on its own machine. Commands:
- `peers.sh list [--json]`: every other live `herr-nilsson-*` agent on every machine: name, machine (`here` or label),
  inbox (its name), repos. A live one also holds the repo its name carries, compared lowercased, so one from before
  this file counts. Not live → ignored. Unreachable machine → warning on stderr, carry on.
- `peers.sh take <owner/name>`: records it for the caller; exit 3, naming holder, machine and pane, when a live peer
  holds it. Taken twice by the same one is fine. `peers.sh drop <owner/name>`.
The caller is the herr-nilsson agent in `$HERDR_PANE_ID`, or `--as <name>` before the rename. start.md step 1 uses `take` in place of
the by-name search (old names `hr-nilson-`, `daddy-` stay covered); SKILL.md says taking on another repo goes through
`take` first, and `drop` when given up. Also "Sessions in other repos are not yours" must agree with it.

**C. Peers (#480).** `peers.sh hello`: mails each live peer once that this one exists (name, machine, repos, inbox), told
ones kept in `<name>.told`. start.md: at start and takeover run list, write the peers into the ledger, run hello; a
received hello → record it, no reply. SKILL.md: org chart gets herr-nilsson ↔ herr-nilsson; mail to a peer only on
use of the shared machine, installs and restarts, open wizards, blockers; no status or acknowledgement.
Wizards: `peers.sh wizards` prints the sessions on this machine with a wizard open (published session state,
`extensions/session-state.ts`, reason "a wizard is open", live processes only), exit 3 if any. `rollout.sh` does not
start an update or a rollout while there is one, and looks again next time; it does not spam its log. A by-hand update
runs the same check first and asks the peers on that machine; an open one holds it until closed.

**D. Focus (#459).** The guard refuses, in any pane that claimed a mailbox (herr-nilsson and sessions, their subagents
too), a bash command that moves the focus: `herdr [--machine x] tab|pane|workspace|agent focus …` and `--focus` on any
herdr command. Text that only mentions it (a grep, a commit message, `--no-focus`) passes as far as can be told. The rule goes
in SKILL.md, prompts/implement-spec.md and the wizard skill: never move the user's focus, name the tab instead. The
wizard's secret pane takes the focus only when the session's own pane has it at that moment, else `--no-focus`.

## Decisions taken without David

- An unreachable machine does not stop a herr-nilsson from starting; it is warned about.
- Any session's open wizard on the machine holds the rollout, read from state by code, not by asking by mail.
