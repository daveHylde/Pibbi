# Resume: spec #437, slots and order

- Spec: https://github.com/daveHylde/Pibbi/issues/437, tickets #438 to #446
- Worktree: /home/david/repos/Pibbi.spec-437-slots-and-order
- Based on `spec/408-nilsson-in-control` (PR #421), by David's choice. Merge that branch in regularly, and main once #421 is merged. The PR for this branch is not merged before #421.
- Can start now: #438 and #439, then #440 to #443. #444 and #445 wait for #408, and #446 for both.
- #440 lands in dotfiles, not here.
- #441 starts with finding out whether an extension can hold back a subagent's start.
- Words: `GLOSSARY.md`. Why load is not measured: `docs/adr/0001-slots-decide-not-machine-load.md`.

## Design

- One command, `scripts/slots.ts`, owns the rules; `slots.ts <subcommand>`. Modules beside it hold the parts, so tickets do not overlap: `scripts/slots.ts` (CLI, machine file, slot store: #438), `scripts/work-order.ts` (the order: #439). `slots.ts order` hands over to work-order.
- The order is a pure function of (issues, marks, holds, clock); reading GitHub is a separate thin layer. #440 to #445 use the function, none copies a rule.
- A slot record names its holder by PID and process start time (`/proc/<pid>/stat`), so a killed holder and a reused PID both free it. Every change of the store happens under one `flock`.
- Heavy slots stay the flocks the dotfiles `heavy` script takes; the slot command only counts them and says who is next.
- Tests use a fake folder, clock and GitHub answers, never the live state dirs, `/run/heavy` or the installed scripts.
- spec408-owner owns `capacity.sh`, `dispatch.sh`, tingfinn's board code and `herr-nilsson/SKILL.md` until it mails that #415 and #416 landed. Mail it before changing what the two scripts print or accept.

## State

- Not started: #438 (worktree 438-slot-command ready, waits for capacity go)
- Not started: #439 (worktree 439-work-order ready, waits for capacity go)
- Not started: #441 (explored: an extension can do it, see 441-findings.md; builds on #438; starts with a spike on the running pi, whose source was not readable)
- Not started: #440, #442, #443
- Waits for #408: #444, #445, then #446
