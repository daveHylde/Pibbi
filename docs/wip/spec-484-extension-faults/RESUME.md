# Spec #484: Faults in Pibbi's extensions

https://github.com/daveHylde/Pibbi/issues/484 · worktree `/home/david/repos/Pibbi.spec-484-extension-faults`

Started by the dispatcher for herr-nilsson-pibbi. Orders: `/home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md`. Owner inbox: `spec484-owner`.

## State

- Done: #427 (PR #492, merged on its own at herr-nilsson's order)
- In progress: #431 (fix round built, checks pass, not merged and not reviewed again)
- Open: #435 (fix goes in David's copy of claude-bridge in `~/dotfiles`; notes below)
- Open: #349 (the weekly workflow closes the issue itself: no `Closes`)

## Next

**Paused 2026-12-22** by herr-nilsson (David: high priority first). Start and merge nothing until the mail `resume`.

Then:
1. Merge `431-mask-closing-quote` (worktree `/home/david/repos/Pibbi.431-mask-closing-quote`, `87674f7`, `88fefe0`) into this branch, remove its worktree.
2. Clibbi's half: branch `431-mask-output-secrets` (worktree `/home/david/repos/clibbi.431-mask-output-secrets`, `6e3ffe3`, `0ce90c4`). Compare its list with Pibbi's, call `verify_gate` again (round 1's findings are fixed; dismissed: SSH remotes masked as addresses, as `user@host` has an address's shape), then open its PR.
3. #435, then #349, one at a time.
4. Verify gate here, PR, ready gate.

Known limits of #431: a JSON value holding ` -p` may swallow the next key and show its value (read from the pattern, untested); `grep 'key: ' …` is masked to the end of the line. Filed outside the spec: #495.

## #435 notes

- Bridge: `~/dotfiles/pi/.pi/agent/extensions/claude-bridge/bridge` (vendored, patches listed in `PATCHES.md`; ours to patch, upstream is not). Live config: committed on dotfiles `main`, loaded by every new session, so build and test in a temp clone first.
- `src/index.ts` deletes a transcript only when the query made no progress (line 2289) or failed to launch (2295).
- A `--no-session` run most likely still has a session ID, so `piSessionId == null` is not the test for it: use `ctx.sessionManager.getSessionFile()` being undefined. To confirm.
- The transcript is needed while the run lasts (resume between turns): delete at the end of the session, not on `/reload`, and only after its writer has exited.
- tingfinn's judge needs no change, so no exemption in the provider-agnostic test.
