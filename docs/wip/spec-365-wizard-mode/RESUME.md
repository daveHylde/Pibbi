# RESUME — spec #365 wizard mode

- Spec: https://github.com/daveHylde/Pibbi/issues/365
- Integration worktree: ~/repos/Pibbi.spec-365-wizard-mode (branch spec/365-wizard-mode)
- Kickoff (verbatim intent): implement-spec for daveHylde/Pibbi#365 (tickets #366 -> #367 -> #368/#369/#370 -> #371, one ticket per subagent, in a worktree via wt, one spec PR). Inbox: `/home/david/.pi/agent/git/github.com/daveHylde/Pibbi/skills/pibbi/herr-nilsson/mail.sh claim pibbi-wizard-mode`. Report to herr-nilsson-jobbi only decide:/waiting:/stuck:/done: via `mail.sh send herr-nilsson-jobbi 'from pibbi-wizard-mode: …'`. Never ask the user. Overnight: decide within spec; decide: only for scope/behaviour changes. PR ready → `skills/pibbi/merge-train/ready-gate.sh <pr>` in Pibbi checkout (merge mode all); after merge, done: spec #365 and close tab.
- Tab: wE:t7P

## Tickets
- [x] #366 tab + plan + viewer (merged; state dir brief.md/plan.json/panes.json, applyOp gate)
- [x] #367 step runner (merged; step.sh, stage.log, steps/<id>.done, wizard_run, wizard_done)
- [x] #368 human-action + secret steps (merged; step.sh --human / --secret --to, <dir>/running = "<id> <pid>")
- [x] #369 failure + mail hold (merged; plan op fix, step.fix, inbox wizard-<slug>, wizardHolds)
- [x] #370 resume + list + abort mail (merged; `aborted: wizard <slug> at step <id>…`)
- [ ] #371 skill + docs — in flight, worktree ~/repos/Pibbi.371-wizard-skill-docs

## Next step
Draft PR #372. Merge #371 when its implementer reports, smoke-test wizard mode in a live herdr tab (temp PIBBI_WIZARD_STATE), then verify_gate. Edit spec #333 stories 28-29 on GitHub once the PR merges.
- For the PR body: secret steps reject multi-line or >=4095-byte values (no PEM keys); a sink's own errors are discarded; nothing was run in a live herdr tab yet.

## Decisions
- herr-nilsson: every ticket implementer runs model `claude-bridge/claude-sonnet-5-6` (overrides standard tier).
- An aborted wizard mails its caller the outcome (story 4: the end report carries the outcome); built in #370.

## Open decisions
none
