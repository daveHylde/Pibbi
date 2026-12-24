# Resume: #714, `heavy --max`

- Spec and only ticket: https://github.com/daveHylde/Pibbi/issues/714, built straight on this branch
- Worktrees: `~/repos/Pibbi.spec-714-heavy-max-size`, and dotfiles branch `714-heavy-max`
- Design: `heavy --max SIZE` caps the size the records give, in the `heavy` script itself, so any slot command works.
  `slots.ts line size` is unchanged. Dotfiles lands first, then the Pibbi PR.
- Next: build, land dotfiles, verify gate (only on herr-nilsson's turn mail), PR
- Local check: none. CI: none.

## State

- In progress: #714 (building)
