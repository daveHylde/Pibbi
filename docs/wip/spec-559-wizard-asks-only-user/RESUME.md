# Spec 559: a wizard asks only for what only the user can do

- Spec: https://github.com/daveHylde/Pibbi/issues/559
- Worktree: `/home/david/repos/Pibbi.spec-559-wizard-asks-only-user`, branch `spec/559-wizard-asks-only-user`
- Owner session: `spec559-owner`, reports to `herr-nilsson-pibbi`
- Draft PR: #625 (tick a ticket's line there when it merges)
- Next: build #563 (worktree `/home/david/repos/Pibbi.563-sign-in`), merge it here, then `verify_gate`
- Open: #563 needs one real sign-in tried; if it takes David's account, ask on a card
- No local full check outside `verify_gate`; tickets run only their targeted test files, through `heavy`
- Before the final review: merge `origin/main`. Run `verify_gate` without holding a heavy slot (standing order)
- 23 Dec 13:42: login sockets gone, reboot likely; no `gh` or `git push` until herr-nilsson mails. Push this branch then
- After a reboot: resume #563 with a fresh `Implementer` from the commits in its worktree
- Open decisions: none

## State

- Merged: #560
- Merged: #561
- Merged: #621
- Merged: #562
- In progress: #563
