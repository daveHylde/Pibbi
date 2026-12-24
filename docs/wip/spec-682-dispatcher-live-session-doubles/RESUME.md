# spec 682

- Spec (lone ticket, takes in #532): https://github.com/daveHylde/Pibbi/issues/682
- Integration worktree: /home/david/repos/Pibbi.spec-682-dispatcher-live-session-doubles; ticket worktree: ~/repos/Pibbi.682-live-session-names (branch `682-live-session-names`)
- Next: herr-nilsson's turn mail for verify_gate, then delete this note, verify_gate, ready, ready gate
- Decided: liveness comes from the published `pibbi/sessions/<pid>.json` files, not from tab labels
- Open: a pi that has not published yet right after a reboot is not covered (say so in the PR)
- Last local check: green (174 dispatch, rollout and restart tests, typecheck) on 5649e10; since then only a comment. PR CI: running

## State

- Done: #682 (landed)
