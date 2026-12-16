# Local patches — pi-opencode-go-rotation

Vendored from npm `@lnilluv/pi-opencode-go-rotation@1.6.0` into Pibbi's `vendor/`
so the patches below travel with Pibbi (edits made directly in
`~/.pi/agent/npm/node_modules/` are lost on every reinstall — do not patch there).

Registered in Pibbi's `package.json` `pi.extensions` as
`./vendor/pi-opencode-go-rotation/dist/index.js`; it no longer belongs in
`settings.json` `packages` (`/pibbi doctor` reports a leftover copy as a twin).

## Why these patches (upstream gap)

Upstream's silent-stall watchdog treats every watchdog timeout as a key-health signal:

1. **A stalled HTTP 200 stream rotated keys AND benched the stalled key in the
   60-minute cooldown** (`rotateToNextKey` always set `cooldowns[active]`). A silent
   stream on a 200 response is an upstream relay hiccup, not a bad credential —
   benching healthy keys for it could exhaust the whole key pool.
2. **A stall aborted the run and then relied on pi's auto-retry**, which modern pi skips
   for an aborted run (`ctx.abort()` marks the run aborted). The turn died on a notice
   that claimed a retry.
3. **`watchdogIdleMs` (90s) applied to the "waiting-for-stream"/"streaming" phases
   too.** A reasoning model that emits no SSE deltas for >90s (buffering relay,
   `PI_REASONING_LEVEL=high`) false-positived as a stall.

## Changes vs upstream 1.6.0 (all in `dist/index.js`, plus one line in `dist/index.d.ts`)

| # | Location | Change |
|---|----------|--------|
| 1 | `rotateToNextKey()` | New `options.cooldown: false` mode: leaves the current key usable and only rotates to a key that is actually free (not quota-blocked, not cooling). 429 paths call it unchanged. |
| 2 | `rotateForWatchdog()` | Rotates on the **first** stall (no same-key retry, removed in patch 7). Stall-driven rotation passes `cooldown: false` so no key gets benched. Kept beside upstream 1.6.0's guard that skips rotation when another session already moved the shared key. |
| 3 | `ProviderIdleWatchdog.schedule()` | Phase-aware idle window: `waiting-for-response` keeps `idleMs`; connected-stream phases use `options.streamIdleMs ?? idleMs`. |
| 4 | `startWatchdog()` | Passes `streamIdleMs = config.watchdogStreamIdleMs > 0 ? that : idleMs * 2` (180s at the default 90s). Optional `watchdogStreamIdleMs` field in `opencode-keys.json` overrides it (the shipped `config-store.d.ts` does not declare the field). |
| 5 | `message_update` / `input` | Reset `watchdogContinues` on real stream activity or a new user input, so a healthy stream restores the re-arm budget (patch 7). |
| 6 | `onTimeout` message | Stall notice reads "rotated to <key>; continuing." (patch 7). |
| 7 | `onTimeout` + `agent_settled` | A stall now rotates immediately and the turn is re-armed by the extension: `ctx.abort()` marks the run **aborted**, and pi skips its auto-retry for an aborted run, so "retrying" never happened. `onTimeout` sets `watchdogContinuePending`; the new `agent_settled` handler calls `pi.sendMessage({customType: "opencode-go-stall-retry", content: ["Continue."], display: false}, {triggerTurn: true})`. Inside `agent_settled` pi defers that call until the run has fully settled, then starts a fresh turn on the rotated key. At most `MAX_WATCHDOG_CONTINUES` (3) consecutive re-arms without streamed output; the next stall only notifies. |
| 8 | `registerCommand("opencode")` | `getArgumentCompletions`: subcommand hints with descriptions, then key numbers (with names) for `use`/`rm`/`home` (plus `off` for `home`) and values for `watchdog`. |
| 9 | `rotateForWatchdog()` | A stall on the home key (upstream 1.6.0's `/opencode home <n>`) while it is free does not rotate: with no cooldown left by patch 1, `applyActiveKey` would pick the home key again anyway, and the notice claimed "rotated to" it. The turn re-arms on the home key ("using <key>; continuing.") under patch 7's cap. |

Observed failure this fixes:
`OpenCode Go timeout: waiting for response stalled after 1m 30s (1m 30s idle); retrying same key.`
followed by nothing at all: `ctx.abort()` sets `AgentSession._agentRunAbortRequested`, `_willRetryAfterAgentEnd()` and `_handlePostAgentRun()` both bail out on that flag, the extension's rewritten retryable error never reaches `_prepareRetry`, and the turn simply ends while the transcript claims a retry. In TUI mode `ctx.abort()` is `restoreQueuedMessagesToEditor({abort:true})` — the same path as pressing Escape — so this is by design, not a regression to work around.

## Re-syncing with upstream

To take a new upstream release, from Pibbi's root:

```bash
(cd /tmp && npm pack @lnilluv/pi-opencode-go-rotation && tar -xzf lnilluv-pi-opencode-go-rotation-*.tgz)
diff -u /tmp/package/dist/index.js vendor/pi-opencode-go-rotation/dist/index.js
# re-apply the patches above onto the new dist, bump version in package.json
npm test && npm run smoke
```

If upstream ever lands equivalent behavior, delete this directory and its
`pi.extensions` entry, and depend on `@lnilluv/pi-opencode-go-rotation` instead.
