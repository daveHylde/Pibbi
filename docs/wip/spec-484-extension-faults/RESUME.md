# Spec #484: Faults in Pibbi's extensions

https://github.com/daveHylde/Pibbi/issues/484 · worktree `/home/david/repos/Pibbi.spec-484-extension-faults`

Started by the dispatcher for herr-nilsson-pibbi. Orders: `/home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md`. Owner inbox: `spec484-owner`.

## State

- Done: #427 (PR #492, merged on its own at herr-nilsson's order)
- In progress: #431 fix round (a mask can start at a closing quote and leak; Pibbi worktree `Pibbi.431-mask-closing-quote`, Clibbi worktree `/home/david/repos/clibbi.431-mask-output-secrets`, which needs its own PR)
- Open: #435 (fix goes in David's copy of claude-bridge in `~/dotfiles`; notes below)
- Open: #349 (the weekly workflow closes the issue itself: no `Closes`)

## Next

#435, then #349; then verify gate, PR, ready gate.

## #435 notes

- Bridge: `~/dotfiles/pi/.pi/agent/extensions/claude-bridge/bridge` (vendored, patches listed in `PATCHES.md`; ours to patch, upstream is not). Live config: committed on dotfiles `main`, loaded by every new session, so build and test in a temp clone first.
- `src/index.ts` deletes a transcript only when the query made no progress (line 2289) or failed to launch (2295).
- A `--no-session` run most likely still has a session ID, so `piSessionId == null` is not the test for it: use `ctx.sessionManager.getSessionFile()` being undefined. To confirm.
- The transcript is needed while the run lasts (resume between turns): delete at the end of the session, not on `/reload`, and only after its writer has exited.
- tingfinn's judge needs no change, so no exemption in the provider-agnostic test.
