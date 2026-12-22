# Spec #484: Faults in Pibbi's extensions

https://github.com/daveHylde/Pibbi/issues/484 · worktree `/home/david/repos/Pibbi.spec-484-extension-faults`

Started by the dispatcher for herr-nilsson-pibbi. Orders: `/home/david/.pi/agent/herr-nilsson/daveHylde_Pibbi.orders.md`. Owner inbox: `spec484-owner`.

## State

- Done: #427 (PR #492, merged on its own at herr-nilsson's order)
- Done: #431 (merged here; Clibbi half merged, daveHylde/Clibbi#119)
- In progress: #435 (built and tested in temp clone `/tmp/dotfiles-435.dIT8/dotfiles`, branch `435-ephemeral-transcripts`, `a21d89c`; reviewed clean; when to land on dotfiles `main` asked as `decide:`)
- Done: #349 (merged here; the weekly workflow closes the issue itself: no `Closes`)

## Next

Resumed for the night run (orders: open no card for David, `decide:` to herr-nilsson-pibbi).

1. Clibbi's second half of #431 (whole YAML block values): worktree `/home/david/repos/clibbi.431-mask-whole-block`, needs a PR.
2. One reviewer on the change since `verify_gate` round 1, then PR and ready gate here.
3. Land #435 when herr-nilsson says when.

Orders from herr-nilsson (2026-12-22, evening):
- Before the ready gate, compare what the verify gate's reviewers were given with `git diff --shortstat origin/main...HEAD` (#517). "No changes" or a smaller diff counts as not reviewed: start the reviewers by hand on the whole diff and fix what they find.
- Every test run, a single file too, goes through `heavy`, one at a time per session, subagents included, `--test-concurrency=2`; only typecheck and lint run bare. Tell every ticket subagent.
- `verify_gate` runs the full tests outside `heavy`: hold one slot while it runs (`heavy sleep 1800 &`, keep the PID, end it after). Skip a repeat round when the full check passed through `heavy` on that commit: CI plus one reviewer on the changes since the last review is enough.
- No `pi update`, no restart of another session, also not after the merge: only herr-nilsson-pibbi installs (a Jobbi session holds a production key only in memory).

Known limits of #431: a JSON value holding ` -p` may swallow the next key and show its value (read from the pattern, untested); `grep 'key: ' …` is masked to the end of the line. Filed outside the spec: #495.

## #435 notes

- Bridge: `~/dotfiles/pi/.pi/agent/extensions/claude-bridge/bridge` (vendored, patches listed in `PATCHES.md`; ours to patch, upstream is not). Live config: committed on dotfiles `main`, loaded by every new session, so build and test in a temp clone first.
- `src/index.ts` deletes a transcript only when the query made no progress (line 2289) or failed to launch (2295).
- A `--no-session` run most likely still has a session ID, so `piSessionId == null` is not the test for it: use `ctx.sessionManager.getSessionFile()` being undefined. To confirm.
- The transcript is needed while the run lasts (resume between turns): delete at the end of the session, not on `/reload`, and only after its writer has exited.
- tingfinn's judge needs no change, so no exemption in the provider-agnostic test.
