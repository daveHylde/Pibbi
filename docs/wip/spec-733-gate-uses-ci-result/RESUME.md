# #733 verify_gate uses CI's result

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/733
- Worktree: ~/repos/Pibbi.spec-733-gate-uses-ci-result (ticket: ~/repos/Pibbi.733-gate-uses-ci-result)
- Design: setting `pibbi.verifyGate.ciChecks` names the check runs that together are the full check. verify_gate counts them, all green on the clean HEAD commit, as a full pass. Anything unclear: local full check.
- Next step: merge the ticket branch here, verify_gate, ready the PR.
- Local check: none. Draft PR CI: none (red on `no docs/wip on main` is expected).
- Open decisions: none

## State

- In progress: #733
